package com.lulu.mobile.host;

import android.system.ErrnoException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.cert.CertPathValidatorException;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;

// HttpURLConnection keeps Android's proxy settings, socket permissions and trust store.
final class LuluFetch {
  private static final ExecutorService workers = Executors.newCachedThreadPool(runnable -> {
    Thread worker = new Thread(runnable, "lulu-fetch");
    worker.setDaemon(true);
    return worker;
  });
  private static final ConcurrentHashMap<Long, Call> active = new ConcurrentHashMap<>();

  private static native boolean receiveHead(long id, String json);
  private static native boolean receiveData(long id, byte[] bytes);
  private static native void complete(long id);
  private static native void failure(long id, boolean receivedHead, String json);

  private static final class Call {
    volatile HttpURLConnection connection;
    volatile boolean cancelled;
  }

  static void start(long id, String method, String url, String headers, byte[] body) {
    Call call = new Call();
    active.put(id, call);
    workers.execute(() -> run(id, call, method, url, headers, body));
  }

  static void cancel(long id) {
    Call call = active.remove(id);
    if (call == null) return;
    call.cancelled = true;
    HttpURLConnection connection = call.connection;
    // Closing a socket can wait for the Android HTTP worker. Keep the VM free to process commands.
    if (connection != null) workers.execute(connection::disconnect);
  }

  private static void run(long id, Call call, String method, String url, String headers, byte[] body) {
    HttpURLConnection connection = null;
    boolean receivedHead = false;
    try {
      connection = (HttpURLConnection) new URL(url).openConnection();
      call.connection = connection;
      if (call.cancelled) return;
      connection.setInstanceFollowRedirects(false);
      connection.setRequestMethod(method);
      connection.setConnectTimeout(30_000);
      connection.setReadTimeout(60_000);
      JSONArray requestHeaders = new JSONArray(headers);
      for (int index = 0; index < requestHeaders.length(); index++) {
        JSONArray pair = requestHeaders.getJSONArray(index);
        connection.addRequestProperty(pair.getString(0), pair.getString(1));
      }
      if (body != null) {
        connection.setDoOutput(true);
        connection.setFixedLengthStreamingMode(body.length);
        if (call.cancelled) return;
        try (OutputStream output = connection.getOutputStream()) { output.write(body); }
      }
      if (call.cancelled) return;
      int status = connection.getResponseCode();
      JSONArray responseHeaders = new JSONArray();
      for (Map.Entry<String, List<String>> header : connection.getHeaderFields().entrySet()) {
        if (header.getKey() == null) continue;
        for (String value : header.getValue()) {
          responseHeaders.put(new JSONArray().put(header.getKey()).put(value));
        }
      }
      JSONObject head = new JSONObject().put("status", status).put("url", connection.getURL().toString())
          .put("headers", responseHeaders);
      receivedHead = receiveHead(id, head.toString());
      if (!receivedHead || call.cancelled) return;
      try (InputStream input = status >= 400 ? connection.getErrorStream() : connection.getInputStream()) {
        if (input != null) {
          byte[] bytes = new byte[64 * 1024];
          while (!call.cancelled) {
            int size = input.read(bytes);
            if (size < 0) break;
            if (size > 0 && !receiveData(id, Arrays.copyOf(bytes, size))) return;
          }
        }
      }
      if (!call.cancelled) complete(id);
    } catch (Exception error) {
      if (!call.cancelled) failure(id, receivedHead, errorRecord(error).toString());
    } finally {
      active.remove(id);
      if (connection != null) connection.disconnect();
    }
  }

  private static String code(Throwable error) {
    if (error instanceof ErrnoException) return Integer.toString(((ErrnoException) error).errno);
    if (error instanceof CertPathValidatorException) return ((CertPathValidatorException) error).getReason().toString();
    return error.getClass().getName();
  }

  private static String reason(Throwable error) {
    return error.getMessage() == null ? error.getClass().getName() : error.getMessage();
  }

  private static JSONObject errorRecord(Throwable error) {
    Map<String, Object> fields = new HashMap<>();
    fields.put("code", code(error));
    fields.put("reason", reason(error));
    if (error.getCause() != null) fields.put("cause", errorRecord(error.getCause()));
    return new JSONObject(fields);
  }
}
