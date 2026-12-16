import { FormData, formDataToBlob } from "./form-data.js";
import type { HostFetchFactory } from "../native-ports.js";

type HeaderInit = Iterable<readonly [string, string]> | Record<string, string>;
type BodyInit = string | ArrayBuffer | ArrayBufferView | URLSearchParams | Blob | FormData;
type BodyStream = ReadableStream<Uint8Array> & { readonly disturbed?: boolean };

interface RequestInit {
  method?: string;
  headers?: HeaderInit;
  body?: BodyInit | null;
  signal?: AbortSignal | null;
  redirect?: "error" | "follow" | "manual";
}

interface ResponseHead {
  status: number;
  statusText: string;
  url: string;
  headers: [string, string][];
}

interface ResponseInit {
  status?: number;
  statusText?: string;
  headers?: HeaderInit;
}

const abandonedRequests = new FinalizationRegistry<() => void>(detach => detach());

function forwardAbort(signal: AbortSignal, request: { abort(): void }): () => void {
  // 用 WeakRef 挂接中止信号，避免长生命周期 signal 把已完成的请求留在内存中。
  const weak = new WeakRef(request);
  const abort = () => weak.deref()?.abort();
  const detach = () => signal.removeEventListener("abort", abort);
  signal.addEventListener("abort", abort, { once: true });
  return detach;
}

function headerName(value: string): string {
  const name = String(value).toLowerCase();
  if (!/^[\w!#$%&'*+.^`|~-]+$/.test(name)) throw new TypeError(`Invalid HTTP header name ${name}`);
  return name;
}

function headerValue(value: string): string {
  const text = String(value).replace(/^[\t \r\n]+|[\t \r\n]+$/g, "");
  if (/[\r\n\0]|[^\u0000-\u00ff]/.test(text)) throw new TypeError("Invalid HTTP header value");
  return text;
}

class FetchHeaders implements Iterable<[string, string]> {
  private readonly headers = new Map<string, string[]>();
  private immutable = false;

  constructor(init?: HeaderInit) {
    if (!init) return;
    const entries = Symbol.iterator in init ? init as Iterable<readonly [string, string]> : Object.entries(init);
    for (const [name, value] of entries) this.append(name, value);
  }

  append(name: string, value: string) {
    if (this.immutable) throw new TypeError("HTTP response headers are immutable");
    const key = headerName(name);
    const next = headerValue(value);
    const values = this.headers.get(key);
    if (values) values.push(next);
    else this.headers.set(key, [next]);
  }

  set(name: string, value: string) {
    if (this.immutable) throw new TypeError("HTTP response headers are immutable");
    this.headers.set(headerName(name), [headerValue(value)]);
  }
  delete(name: string) {
    if (this.immutable) throw new TypeError("HTTP response headers are immutable");
    this.headers.delete(headerName(name));
  }
  seal() { this.immutable = true; }
  has(name: string) { return this.headers.has(headerName(name)); }
  get(name: string) { return this.headers.get(headerName(name))?.join(", ") ?? null; }
  getSetCookie() { return this.headers.get("set-cookie")?.slice() ?? []; }

  *entries(): IterableIterator<[string, string]> {
    for (const key of [...this.headers.keys()].sort()) {
      const values = this.headers.get(key)!;
      if (key === "set-cookie") {
        for (const value of values) yield [key, value];
      } else yield [key, values.join(", ")];
    }
  }

  *keys() { for (const [key] of this.entries()) yield key; }
  *values() { for (const [, value] of this.entries()) yield value; }
  [Symbol.iterator]() { return this.entries(); }
  forEach(visitor: (value: string, key: string, headers: FetchHeaders) => void, self?: unknown) {
    for (const [key, value] of this) visitor.call(self, value, key, this);
  }
}

function encodeBody(body: BodyInit, headers: FetchHeaders): Uint8Array | Blob {
  if (typeof body === "string") {
    if (!headers.has("content-type")) headers.set("content-type", "text/plain;charset=UTF-8");
    return new TextEncoder().encode(body);
  }
  if (body instanceof URLSearchParams) {
    if (!headers.has("content-type")) headers.set("content-type", "application/x-www-form-urlencoded;charset=UTF-8");
    return new TextEncoder().encode(String(body));
  }
  if (body instanceof FormData) {
    // multipart 的 boundary 由编码结果决定，必须用生成值覆盖调用方给的 content-type。
    const encoded = formDataToBlob(body);
    headers.set("content-type", encoded.type);
    return encoded;
  }
  if (body instanceof Blob) {
    if (body.type && !headers.has("content-type")) headers.set("content-type", body.type);
    return body;
  }
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  if (ArrayBuffer.isView(body)) return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
  throw new TypeError("Unsupported HTTP request body");
}

class FetchRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: FetchHeaders;
  readonly signal: AbortSignal;
  readonly redirect: "error" | "follow" | "manual";
  readonly body: BodyInit | null;

  constructor(input: string | URL | FetchRequest, init: RequestInit = {}) {
    const prior = input instanceof FetchRequest ? input : undefined;
    this.url = prior?.url ?? new URL(String(input)).href;
    this.method = (init.method ?? prior?.method ?? "GET").toUpperCase();
    this.headers = new FetchHeaders(init.headers ?? prior?.headers);
    this.signal = init.signal ?? prior?.signal ?? new AbortController().signal;
    this.redirect = init.redirect ?? prior?.redirect ?? "follow";
    this.body = init.body === undefined ? prior?.body ?? null : init.body;
    if (this.body !== null && (this.method === "GET" || this.method === "HEAD")) {
      throw new TypeError(`${this.method} cannot have a request body`);
    }
  }

  clone() { return new FetchRequest(this); }
}

class FetchResponse {
  type = "default";
  readonly headers: FetchHeaders;
  readonly status: number;
  readonly statusText: string;
  url = "";
  redirected = false;
  body: BodyStream | null;

  constructor(body: BodyInit | BodyStream | null = null, init: ResponseInit = {}) {
    this.headers = new FetchHeaders(init.headers);
    this.status = init.status ?? 200;
    this.statusText = init.statusText ?? "";
    if (body instanceof ReadableStream || body === null) this.body = body;
    else {
      const bytes = encodeBody(body, this.headers);
      this.body = bytes instanceof Blob ? bytes.stream() : new ReadableStream<Uint8Array>({ start(controller) {
        if (bytes.length > 0) controller.enqueue(bytes.slice());
        controller.close();
      } });
    }
  }

  static fromNetwork(body: BodyStream | null, head: ResponseHead, redirected: boolean) {
    const response = new FetchResponse(body, head);
    response.type = "basic";
    response.url = head.url;
    response.redirected = redirected;
    // 原生返回的响应头是只读快照，与浏览器 Response 保持一致。
    response.headers.seal();
    return response;
  }

  get ok() { return this.status >= 200 && this.status < 300; }
  get bodyUsed() { return this.body?.disturbed === true; }

  clone() {
    if (this.bodyUsed || this.body?.locked) throw new TypeError("HTTP response body is already in use");
    let clone: BodyStream | null = null;
    if (this.body) [this.body, clone] = this.body.tee();
    return this.type === "basic"
      ? FetchResponse.fromNetwork(clone, { url: this.url, status: this.status,
        statusText: this.statusText, headers: [...this.headers] }, this.redirected)
      : new FetchResponse(clone, this);
  }

  async arrayBuffer(): Promise<ArrayBuffer> {
    if (this.bodyUsed || this.body?.locked) throw new TypeError("HTTP response body is already in use");
    if (!this.body) return new ArrayBuffer(0);
    const reader = this.body.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        chunks.push(next.value);
        length += next.value.byteLength;
      }
    } finally {
      reader.releaseLock();
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes.buffer;
  }

  async text() { return new TextDecoder().decode(await this.arrayBuffer()); }
  async json(): Promise<unknown> { return JSON.parse(await this.text()); }
  async blob() { return new Blob([await this.arrayBuffer()], { type: this.headers.get("content-type") ?? "" }); }
}

async function fetchThroughHost(factory: HostFetchFactory, input: string | URL | FetchRequest, init?: RequestInit): Promise<FetchResponse> {
  const { url, method, headers, redirect, signal, body } = new FetchRequest(input, init);
  signal.throwIfAborted();
  const encoded = body === null ? undefined : encodeBody(body, headers);
  const bytes = encoded instanceof Blob ? new Uint8Array(await encoded.arrayBuffer()) : encoded;
  signal.throwIfAborted();
  const port = factory();
  // 一次 fetch 对应一个一次性原生通道；finish 同时解除中止监听和终结器注册。
  let finished = false;
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  const request = {
    finish() {
      finished = true;
      detach();
      abandonedRequests.unregister(request);
    },
    abort() {
      port.cancel();
      stream?.error(signal.reason);
      request.finish();
    },
  };
  const detach = forwardAbort(signal, request);
  // 若调用方丢弃响应且不再引用 request，终结器会在 GC 时移除 signal 上的监听。
  abandonedRequests.register(request, detach, request);

  try {
    const response = await port.open(JSON.stringify({ url, method, headers: [...headers], redirect }), bytes);
    signal.throwIfAborted();
    const head = JSON.parse(response) as ResponseHead;
    // 无响应体状态和 HEAD 必须立刻关闭通道，否则读取端会等待一个永远不会到来的 read。
    if (head.status === 204 || head.status === 205 || head.status === 304 || method === "HEAD") {
      port.cancel();
      request.finish();
      return FetchResponse.fromNetwork(null, head, head.url !== url);
    }
    // highWaterMark: 0 让每次拉取都由消费方驱动，形成端到端背压而非在 QuickJS 内积压数据。
    const content = new ReadableStream<Uint8Array>({
      start(controller) { stream = controller; },
      async pull(controller) {
        try {
          const chunk = await port.read();
          if (finished) return;
          if (chunk == null) {
            request.finish();
            controller.close();
          } else controller.enqueue(chunk);
        } catch (error) {
          if (finished) return;
          port.cancel();
          request.finish();
          controller.error(error);
        }
      },
      cancel() {
        port.cancel();
        request.finish();
      },
    }, { highWaterMark: 0 });
    return FetchResponse.fromNetwork(content, head, head.url !== url);
  } catch (error) {
    port.cancel();
    request.finish();
    if (signal.aborted) throw signal.reason;
    throw error;
  }
}

export function installFetch(factory: HostFetchFactory): void {
  Object.assign(globalThis, {
    FormData, fetch: (input: string | URL | FetchRequest, init?: RequestInit) => fetchThroughHost(factory, input, init),
    Headers: FetchHeaders, Request: FetchRequest, Response: FetchResponse,
  });
}
