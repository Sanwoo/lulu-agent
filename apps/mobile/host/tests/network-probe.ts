import { installNativeCompat, type NativeCompatHost } from "../../../../packages/node-compat/src/host/native-host.js";
import { installFetch } from "../../quickjs-host/adapters/fetch.js";
import { installWebSocket } from "../../quickjs-host/adapters/websocket.js";
import type { NativeHostPorts } from "../../quickjs-host/native-ports.js";

const AUTHORIZATION = "Bearer replay-fixture";

export async function openBusinessRuntime(host: NativeCompatHost, _vault?: unknown, _storedPreferences?: string, _writePreferences?: (json: string) => void, ports?: NativeHostPorts) {
  const release = installNativeCompat(host);
  installFetch(ports!.fetch);
  installWebSocket(ports!.websocket);
  const controller = new AbortController();
  const marker = new Error("replay was explicitly cancelled");
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  return {
    async dispatch(command: string): Promise<string> {
      switch (command) {
        case "form-data": {
          const form = new FormData();
          form.append("note", "表单内容");
          form.append("upload", new File(["file content"], "fixture.txt", { type: "text/plain" }));
          const response = new Response(form);
          const type = response.headers.get("content-type");
          const body = await response.text();
          return JSON.stringify({
            multipart: type?.startsWith("multipart/form-data; boundary="),
            value: body.includes("表单内容"),
            file: body.includes('name="upload"; filename="fixture.txt"') && body.includes("file content"),
          });
        }
        case "websocket:options": {
          const options = { headers: { Authorization: AUTHORIZATION } };
          try {
            new WebSocket("wss://localhost:1", options as unknown as string);
          } catch (error) {
            if (error instanceof TypeError) return "fallback";
            throw error;
          }
          throw new Error("Browser WebSocket silently accepted Node-style options");
        }
        case "open": {
          const response = await fetch("http://localhost:3000/lulu-network-probe", {
            method: "POST", body: "真实流", signal: controller.signal,
            headers: { Authorization: AUTHORIZATION },
          });
          reader = response.body!.getReader();
          const first = await reader.read();
          return JSON.stringify({ status: response.status, header: response.headers.get("X-Replay"),
            text: new TextDecoder().decode(first.value) });
        }
        case "pending": {
          try {
            await reader!.read();
            return "resolved";
          } catch (error) {
            if (error !== marker) throw error;
            return marker.message;
          }
        }
        case "abort":
          controller.abort(marker);
          return "cancelled";
        default:
          throw new Error("Unknown fixture command");
      }
    },
    async close() { release(); },
  };
}
