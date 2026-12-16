import { test } from "node:test";
import assert from "node:assert/strict";
import { createOpenAiRealtimeProtocol } from "@lulu/runtime/voice";
import { FACE_EXPRESSION_IDS } from "@lulu/runtime/face";
import {
  AUTONOMOUS_EXPRESSIONS,
  VoiceExpressionOverlay,
  VoiceRuntime,
  type VoiceAudioPort,
  type VoiceSocket,
} from "../../business/voice/index.js";
import { wait } from "../helpers/async.js";

function createAudio(): VoiceAudioPort {
  return {
    beginWake: () => 0, startWake: async () => true, requestPermission: () => "granted",
    start: () => {}, stop: () => {}, enqueue: () => {}, clearPlayback: () => {}, setMuted: () => {},
    setCaptureMode: () => {}, playReadyCue: () => {}, drainCapture: () => [],
    status: () => ({ state: "running", permission: "granted", error: "", queuedPlaybackMs: 0,
      captureMode: "idle", wakeWord: "", kwsReady: true }),
  };
}

function createVault() {
  const slots = new Map<string, string>([
    ["voice", JSON.stringify({ apiKeys: { openai: "key" }, providerId: "openai" })],
  ]);
  return {
    slots,
    get: (key: string) => slots.get(key) ?? "",
    set: (key: string, value: string) => { slots.set(key, value); },
    remove: (key: string) => { slots.delete(key); },
  };
}

class Socket implements VoiceSocket {
  writes: any[] = [];
  private reader?: (value: string | null) => void;
  private pending: Array<string | null> = [];
  read(): Promise<string | null> {
    if (this.pending.length) return Promise.resolve(this.pending.shift()!);
    return new Promise((resolve) => { this.reader = resolve; });
  }
  async write(value: string) { this.writes.push(JSON.parse(value)); }
  async close() { this.push(null); }
  push(value: unknown) {
    const raw = value === null ? null : JSON.stringify(value);
    if (this.reader) { const read = this.reader; this.reader = undefined; read(raw); }
    else this.pending.push(raw);
  }
}

test("explicit expression replaces the previous one, expires, and lasts through user speech", async () => {
  const applied: Array<string | null> = [];
  const overlay = new VoiceExpressionOverlay((expression) => applied.push(expression));
  const first = overlay.set({ expression: "wink", intent: "explicit", duration_ms: 1_000 });
  assert.deepEqual(first, { applied: true, expression: "wink", intent: "explicit", duration_ms: 1_000 });
  assert.equal(overlay.current(), "wink");
  const second = overlay.set({ expression: "laughing", intent: "explicit", duration_ms: 1_000 });
  assert.equal(second.duration_ms, 1_000);
  assert.equal(overlay.current(), "laughing");
  overlay.clearAutonomous();
  assert.equal(overlay.current(), "laughing", "user speech removed an explicit expression");
  await wait(1_050);
  assert.equal(overlay.current(), null);
  assert.deepEqual(applied, ["wink", "laughing", null]);
});

test("autonomous expression is refused while explicit is active and clears on user speech", () => {
  const applied: Array<string | null> = [];
  const overlay = new VoiceExpressionOverlay((expression) => applied.push(expression));
  overlay.set({ expression: "wink", intent: "explicit" });
  assert.equal(overlay.current(), "wink");
  const refused = overlay.set({ expression: "curious", intent: "autonomous" });
  assert.equal(refused.reason, "explicit_expression_active");
  assert.equal(overlay.current(), "wink");
  overlay.clear();
  const autonomous = overlay.set({ expression: "curious", intent: "autonomous" });
  assert.equal(autonomous.duration_ms, 2_500);
  assert.equal(overlay.current(), "curious");
  overlay.clearAutonomous();
  assert.equal(overlay.current(), null);
  assert.deepEqual(applied, ["wink", null, "curious", null]);
  overlay.clear();
});

test("expression arguments reject unknown ids, non-autonomous ids and out-of-range durations", () => {
  const overlay = new VoiceExpressionOverlay(() => {});
  assert.throws(() => overlay.set({ expression: "not_a_face", intent: "explicit" }), /Unknown face expression/);
  assert.throws(() => overlay.set({ expression: "sleeping", intent: "autonomous" }), /not an autonomous expression/);
  assert.throws(() => overlay.set({ expression: "wink", intent: "explicit", duration_ms: 999 }), /1000 to 15000/);
  assert.throws(() => overlay.set({ expression: "wink", intent: "explicit", duration_ms: 15_001 }), /1000 to 15000/);
  assert.throws(() => overlay.set({ expression: "wink", intent: "loud" }), /explicit or autonomous/);
  assert.equal(overlay.set({ expression: "wink", intent: "explicit" }).duration_ms, 4_000);
  overlay.clear();
});

test("catalog covers 63 expressions and the autonomous subset starts at group 2", () => {
  assert.equal(FACE_EXPRESSION_IDS.length, 63);
  assert.ok(AUTONOMOUS_EXPRESSIONS.has("happy_squint"));
  assert.ok(AUTONOMOUS_EXPRESSIONS.has("pomodoro_timer"));
  assert.ok(!AUTONOMOUS_EXPRESSIONS.has("sleeping"));
  assert.ok(!AUTONOMOUS_EXPRESSIONS.has("task_verified"));
  for (const id of ["curious", "aha_eureka", "confused", "wave_bye"]) {
    assert.ok(AUTONOMOUS_EXPRESSIONS.has(id), `${id} missing from autonomous set`);
  }
});

test("realtime session registers the expression tool and clears overlays on stop and user speech", async () => {
  const applied: Array<string | null> = [];
  const overlay = new VoiceExpressionOverlay((expression) => applied.push(expression));
  const socket = new Socket();
  const voice = new VoiceRuntime({
    vault: createVault(), audio: createAudio(), protocol: createOpenAiRealtimeProtocol({}),
    expression: overlay, canAutoStandby: () => false,
    connect: async () => socket, onState: () => {},
  });
  await voice.start();
  const tools = socket.writes[0]?.session?.tools ?? [];
  assert.ok(tools.some((tool: { name: string }) => tool.name === "set_lulu_expression"), "expression tool missing from handshake");
  socket.push({ type: "session.created" });
  socket.push({ type: "session.updated", session: { id: "s" } });
  await wait(25);
  socket.push({ type: "response.created", response: { id: "r1" } });
  socket.push({
    type: "response.function_call_arguments.done", response_id: "r1", call_id: "expr-1",
    name: "set_lulu_expression", arguments: JSON.stringify({ expression: "curious", intent: "autonomous" }),
  });
  await wait(35);
  assert.equal(overlay.current(), "curious");
  const output = socket.writes.find((frame) => frame.item?.type === "function_call_output" && frame.item.call_id === "expr-1")?.item.output;
  assert.equal(JSON.parse(output).applied, true);
  socket.push({ type: "input_audio_buffer.speech_started" });
  await wait(25);
  assert.equal(overlay.current(), null, "autonomous expression survived the next user utterance");
  overlay.set({ expression: "wink", intent: "explicit" });
  socket.push({ type: "input_audio_buffer.speech_started" });
  await wait(25);
  assert.equal(overlay.current(), "wink", "explicit expression was cleared by user speech");
  voice.stop();
  assert.equal(overlay.current(), null, "stopping the session left an expression overlay");
  assert.deepEqual(applied, ["curious", null, "wink", null]);
});
