import { test } from "node:test";
import assert from "node:assert/strict";
import { createOpenAiRealtimeProtocol, DEFAULT_VOICE_ENDPOINTS } from "@lulu/runtime/voice";
import { VoiceRuntime, type VoiceAudioPort, type VoiceSocket } from "../../business/voice/index.js";

function createAudio(): VoiceAudioPort {
  return {
    beginWake: () => 0, startWake: async () => true, requestPermission: () => "granted",
    start: () => {}, stop: () => {}, enqueue: () => {}, clearPlayback: () => {}, setMuted: () => {},
    setCaptureMode: () => {}, playReadyCue: () => {}, drainCapture: () => [],
    status: () => ({ state: "running", permission: "granted", error: "", queuedPlaybackMs: 0,
      captureMode: "idle", wakeWord: "", kwsReady: true }),
  };
}

function createVault(initial?: unknown) {
  const slots = new Map<string, string>();
  if (initial !== undefined) slots.set("voice", JSON.stringify(initial));
  return {
    slots,
    get: (key: string) => slots.get(key) ?? "",
    set: (key: string, value: string) => { slots.set(key, value); },
    remove: (key: string) => { slots.delete(key); },
  };
}

test("providers default to their official endpoint when no override is saved", () => {
  const vault = createVault({ apiKey: "key", providerId: "openai" });
  const voice = new VoiceRuntime({
    vault, audio: createAudio(), connect: async () => { throw new Error("not connected"); },
    onState: () => {}, canAutoStandby: () => false, protocol: createOpenAiRealtimeProtocol({}),
  });
  assert.equal(voice.configuration().endpoint, "");
  assert.equal(DEFAULT_VOICE_ENDPOINTS.openai, "wss://api.openai.com/v1/realtime");
  voice.close();
});

test("saved endpoint is per provider and reaches the handshake", async () => {
  const vault = createVault({ apiKeys: { openai: "key" }, providerId: "openai" });
  const urls: string[] = [];
  const socket: VoiceSocket = { read: () => new Promise(() => {}), write: async () => {}, close: async () => {} };
  const voice = new VoiceRuntime({
    vault, audio: createAudio(), onState: () => {}, canAutoStandby: () => false,
    connect: async (url) => { urls.push(url); return socket; },
  });
  voice.configureEndpoint("ws://127.0.0.1:8765/v1");
  assert.equal(voice.configuration().endpoint, "ws://127.0.0.1:8765/v1");
  assert.equal(voice.configuration().providerId, "openai");
  await voice.start();
  assert.equal(urls.length, 1);
  assert.ok(urls[0].startsWith("ws://127.0.0.1:8765/v1?"), `unexpected endpoint ${urls[0]}`);

  // 端点按服务商存桶：切到豆包后不能复用 OpenAI 的地址。
  voice.selectProvider("doubao");
  assert.equal(voice.configuration().endpoint, "");
  voice.selectProvider("openai");
  assert.equal(voice.configuration().endpoint, "ws://127.0.0.1:8765/v1");

  voice.clearCredentials();
  assert.equal(JSON.parse(vault.slots.get("voice") ?? "{}").endpoints.openai, "ws://127.0.0.1:8765/v1");
  voice.configureEndpoint("");
  assert.equal(voice.configuration().endpoint, "");
  assert.equal(JSON.parse(vault.slots.get("voice") ?? "{}").endpoints, undefined);
  voice.close();
});

test("provider switch keeps each service's key and speaker id", () => {
  const vault = createVault({ apiKeys: { doubao: "doubao-key" }, providerId: "doubao" });
  const voice = new VoiceRuntime({
    vault, audio: createAudio(), connect: async () => { throw new Error("not connected"); },
    onState: () => {}, canAutoStandby: () => false,
  });
  voice.configureVoiceId("zh_female_vv_uranus_bigtts");
  voice.selectProvider("openai");
  voice.configure("openai-key");
  voice.configureVoiceId("cedar");
  assert.equal(voice.configuration().voiceId, "cedar");
  voice.selectProvider("doubao");
  assert.equal(voice.configuration().voiceId, "zh_female_vv_uranus_bigtts");
  voice.selectProvider("openai");
  const saved = JSON.parse(vault.slots.get("voice") ?? "{}");
  assert.equal(saved.apiKeys.openai, "openai-key");
  assert.equal(saved.voiceIds.openai, "cedar");
  assert.equal(saved.providerId, "openai");
  assert.deepEqual(voice.configuration().configuredProviders, { doubao: true, moss: false, openai: true });
  voice.close();
});

test("endpoint overrides reject non-WebSocket URLs and credentials", () => {
  const vault = createVault({ apiKey: "key", providerId: "openai" });
  const voice = new VoiceRuntime({
    vault, audio: createAudio(), connect: async () => { throw new Error("not connected"); },
    onState: () => {}, canAutoStandby: () => false, protocol: createOpenAiRealtimeProtocol({}),
  });
  assert.throws(() => voice.configureEndpoint("https://api.openai.com/v1/realtime"));
  assert.throws(() => voice.configureEndpoint("wss://user:pass@example.com/v1"));
  assert.throws(() => voice.configureEndpoint("wss://example.com/v1#fragment"));
  assert.equal(voice.configuration().endpoint, "");
  voice.close();
});
