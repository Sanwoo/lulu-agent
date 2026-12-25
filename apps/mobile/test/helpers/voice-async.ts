import type { VoiceAudioPort, VoiceSocket } from "../../business/voice/index.js";

export { check } from "./async.js";

export class MockVoiceSocket implements VoiceSocket {
  writes: Array<Record<string, any>> = [];
  closed = false;
  private reader?: (value: string | null) => void;
  private pending: Array<string | null> = [];

  read(): Promise<string | null> {
    if (this.pending.length) return Promise.resolve(this.pending.shift()!);
    if (this.closed) return Promise.resolve(null);
    return new Promise((resolve) => {
      this.reader = resolve;
    });
  }

  async write(value: string | Uint8Array): Promise<void> {
    if (typeof value === "string") this.writes.push(JSON.parse(value));
  }

  async close(): Promise<void> {
    this.closed = true;
    this.push(null);
  }

  push(value: unknown): void {
    const raw = value === null ? null : JSON.stringify(value);
    if (this.reader) {
      const resolve = this.reader;
      this.reader = undefined;
      resolve(raw);
    } else {
      this.pending.push(raw);
    }
  }
}

export function createPassiveAudio(): VoiceAudioPort {
  return {
    beginWake: () => 0, startWake: async () => true, requestPermission: () => "granted",
    start: () => {}, stop: () => {}, enqueue: () => {}, clearPlayback: () => {}, setMuted: () => {},
    setCaptureMode: () => {}, playReadyCue: () => {}, drainCapture: () => [],
    status: () => ({ state: "running", permission: "granted", error: "", queuedPlaybackMs: 0,
      captureMode: "idle", wakeWord: "", kwsReady: true }),
  };
}

export function readDoubaoToolOutput(writes: Array<Record<string, any>>, callId: string): Record<string, any> {
  const frame = writes.find(
    (w) => w.type === "conversation.item.create" && w.items?.[0]?.call_id === callId,
  );
  const raw = frame?.items?.[0]?.content?.[0]?.text ?? "{}";
  return JSON.parse(raw);
}

export function createMockAudio() {
  let state = "idle";
  let captureMode = "idle";
  let queuedPlaybackMs = 0;
  const port: VoiceAudioPort = {
    beginWake: () => 0, startWake: async () => { port.setCaptureMode("kws"); return true; },
    requestPermission: () => "granted",
    start: () => {
      state = "running";
      captureMode = "conversation";
    },
    setCaptureMode: (mode) => {
      state = "running";
      captureMode = mode;
    },
    playReadyCue: () => {},
    stop: () => {
      state = "idle";
      captureMode = "idle";
      queuedPlaybackMs = 0;
    },
    enqueue: (pcm) => {
      queuedPlaybackMs += pcm.length / 48;
    },
    clearPlayback: () => {
      queuedPlaybackMs = 0;
    },
    setMuted: () => {},
    drainCapture: () => [],
    status: () => ({
      state,
      permission: "granted",
      error: "",
      queuedPlaybackMs,
      captureMode,
      wakeWord: "",
      kwsReady: true,
    }),
  };
  return {
    port,
    setQueuedPlaybackMs(ms: number) {
      queuedPlaybackMs = ms;
    },
  };
}
