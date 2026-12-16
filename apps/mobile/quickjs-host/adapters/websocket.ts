import { createBareStageError } from "../../shared/stage-error.js";
import type { HostWebSocketFactory, HostWebSocketPort } from "../native-ports.js";

type ReadFrame = { kind: "text"; data: string }
  | { kind: "binary"; data: Uint8Array }
  | { kind: "close"; code: number; reason: string };

type CloseFrame = Extract<ReadFrame, { kind: "close" }>;

export function createWebSocketConnector(factory: HostWebSocketFactory) {
  // 语音等业务连接使用系统信任链；这里与浏览器兼容层分开，避免改变其握手策略。
  return (url: string, options: { headers?: Record<string, string>; signal?: AbortSignal } = {}) =>
    openSocket(factory, url, options, [], true);
}

async function openSocket(factory: HostWebSocketFactory, url: string, options: { headers?: Record<string, string>; signal?: AbortSignal },
  protocols: string[], systemTrust: boolean) {
  const { signal } = options;
  signal?.throwIfAborted();
  const handshake = factory();
  const cancel = () => handshake.cancel();
  signal?.addEventListener("abort", cancel, { once: true });
  let port: HostWebSocketPort;
  try {
    port = await handshake.open(url, JSON.stringify(Object.entries(options.headers ?? {})), protocols.join(", "), systemTrust);
    // 握手期间已被取消时，原生侧可能仍成功返回；必须主动关闭这个晚到连接。
    if (signal?.aborted) void port.close(1000, "").catch(error => console.error(error));
    signal?.throwIfAborted();
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    if (error && typeof error === "object" && "code" in error && typeof error.code === "string") {
      const status = /^HTTP_(\d+)$/.exec(error.code)?.[1];
      if (status) Object.assign(error, { status: Number(status) });
    }
    throw error;
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
  let terminal: CloseFrame | undefined;
  let acknowledgedClose: CloseFrame | undefined;
  return {
    protocol: port.protocol,
    get closeCode() { return (terminal ?? acknowledgedClose)?.code; },
    get closeReason() { return (terminal ?? acknowledgedClose)?.reason; },
    async read(): Promise<string | Uint8Array | null> {
      // 收到 close 帧后固定返回 null，后续读取不再向原生端口发请求。
      if (terminal) return null;
      const frame = await port.read();
      if (frame.kind !== "close") return frame.data;
      terminal = frame;
      return null;
    },
    write(value: string | Uint8Array) {
      return typeof value === "string" ? port.write(value, undefined) : port.write(undefined, value);
    },
    async close(code = 1000, reason = "") {
      // 已收到对端关闭或已发送关闭帧时不再重复关闭，保留首次关闭原因。
      if (!terminal && !acknowledgedClose) acknowledgedClose = await port.close(code, reason);
    },
  };
}

type SocketEvent = { type: "open" }
  | { type: "message"; data: string | ArrayBuffer }
  | { type: "error"; error: unknown; message: string }
  | { type: "close"; code: number; reason: string; wasClean: boolean };
type SocketEventType = SocketEvent["type"];
type SocketListener<T extends SocketEventType> = (event: Extract<SocketEvent, { type: T }>) => void;

class NativeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readonly CONNECTING = NativeWebSocket.CONNECTING;
  readonly OPEN = NativeWebSocket.OPEN;
  readonly CLOSING = NativeWebSocket.CLOSING;
  readonly CLOSED = NativeWebSocket.CLOSED;

  private state: number = NativeWebSocket.CONNECTING;
  private connection?: Awaited<ReturnType<ReturnType<typeof createWebSocketConnector>>>;
  private readonly listeners = new Map<SocketEventType, Set<(event: SocketEvent) => void>>();
  private readonly opening = new AbortController();
  private openingClose?: { code: number; reason: string };
  private lastError?: string;
  onopen: SocketListener<"open"> | null = null;
  onmessage: SocketListener<"message"> | null = null;
  onerror: SocketListener<"error"> | null = null;
  onclose: SocketListener<"close"> | null = null;

  constructor(private readonly factory: HostWebSocketFactory, readonly url: string | URL, protocols?: string | Iterable<string>) {
    const selected = protocols === undefined ? [] : typeof protocols === "object" && protocols !== null
      ? [...protocols].map(String) : [String(protocols)];
    const unique = new Set(selected);
    if (unique.size !== selected.length || selected.some(protocol => !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(protocol))) {
      throw new SyntaxError("Invalid or duplicate WebSocket protocol");
    }
    void this.run(selected);
  }

  get readyState() { return this.state; }
  get protocol() { return this.connection?.protocol ?? ""; }

  addEventListener<T extends SocketEventType>(type: T, listener: SocketListener<T>) {
    const listeners = this.listeners.get(type) ?? new Set();
    listeners.add(listener as (event: SocketEvent) => void);
    this.listeners.set(type, listeners);
  }

  removeEventListener<T extends SocketEventType>(type: T, listener: SocketListener<T>) {
    this.listeners.get(type)?.delete(listener as (event: SocketEvent) => void);
  }

  private emit<T extends SocketEvent>(event: T, listener: ((event: T) => void) | null) {
    function invoke(socket: NativeWebSocket, callback: (event: T) => void) {
      try { callback.call(socket, event); }
      catch (error) { console.error(error); }
    }
    if (listener) invoke(this, listener);
    for (const callback of [...(this.listeners.get(event.type) ?? [])]) invoke(this, callback);
  }

  private async run(protocols: string[]) {
    try {
      const connection = await openSocket(this.factory, String(this.url), { signal: this.opening.signal }, protocols, false);
      this.connection = connection;
      // close() 可能在握手完成前被调用；此时先关闭新连接，不能再派发 open 事件。
      if (this.openingClose) await connection.close(this.openingClose.code, this.openingClose.reason);
      else {
        this.state = NativeWebSocket.OPEN;
        this.emit({ type: "open" }, this.onopen);
      }
      for (;;) {
        const data = await connection.read();
        if (data === null) break;
        // 进入 CLOSING 后的帧不再派发，避免 close 之后仍触发业务消息。
        if (this.state === NativeWebSocket.OPEN) {
          this.emit({ type: "message", data: typeof data === "string" ? data : new Uint8Array(data).buffer }, this.onmessage);
        }
      }
      this.state = NativeWebSocket.CLOSED;
      this.emit({ type: "close", code: connection.closeCode ?? 1005, reason: connection.closeReason ?? "", wasClean: true }, this.onclose);
    } catch (error) {
      this.state = NativeWebSocket.CLOSED;
      this.report(error);
      this.emit({ type: "close", code: 1006, reason: "", wasClean: false }, this.onclose);
    } finally {
      this.connection = undefined;
    }
  }

  private report(error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    // 同一失败可能从写队列和读循环各报一次，按消息去重避免重复触发 onerror。
    if (message === this.lastError) return;
    this.lastError = message;
    this.emit({ type: "error", error, message }, this.onerror);
  }

  send(value: string | ArrayBuffer | ArrayBufferView) {
    if (this.state === NativeWebSocket.CONNECTING) throw new Error("WebSocket connection is still starting");
    if (!this.connection || this.state !== NativeWebSocket.OPEN) return;
    const data = typeof value === "string" ? value : value instanceof ArrayBuffer
      ? new Uint8Array(value) : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    void this.connection.write(data).catch(error => this.report(error));
  }

  close(code = 1000, reason = "") {
    if (this.state >= NativeWebSocket.CLOSING) return;
    if (code !== 1000 && (code < 3000 || code > 4999)) throw new RangeError("Invalid WebSocket close code");
    if (new TextEncoder().encode(reason).byteLength > 123) throw new RangeError("WebSocket close reason exceeds 123 bytes");
    this.state = NativeWebSocket.CLOSING;
    // 连接尚未建立时只能中止握手；成功返回的连接会在 run() 中补做关闭。
    if (this.connection) void this.connection.close(code, reason).catch(error => this.report(error));
    else {
      this.openingClose = { code, reason };
      this.opening.abort(createBareStageError({ stage: "network.websocket.open", code: "ABORT_ERR", reason: "WebSocket was closed before connecting" }));
    }
  }
}

export function installWebSocket(factory: HostWebSocketFactory) {
  class HostWebSocket extends NativeWebSocket {
    constructor(url: string | URL, protocols?: string | Iterable<string>) {
      super(factory, url, protocols);
    }
  }
  Object.assign(globalThis, { WebSocket: HostWebSocket });
}
