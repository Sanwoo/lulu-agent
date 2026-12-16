import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { NOOP_TRACER } from "@lulu/runtime/telemetry";
import type { MobileRuntime } from "../../business/application.js";
import type { Vault } from "../../business/vault.js";
import type { VoiceAudioPort, VoiceSocket } from "../../business/voice/index.js";
import type { ForegroundTasks } from "../../quickjs-host/controllers/tasks.js";
import { VoiceController } from "../../quickjs-host/controllers/voice.js";
import type { VoiceView } from "../../shared/protocol/index.js";
import type { AppPreferences } from "../../shared/preferences.js";

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

interface SocketFixture {
  socket: VoiceSocket;
  writes: Array<Record<string, unknown>>;
  push(value: unknown): void;
  readonly closed: boolean;
}

function createSocket(): SocketFixture {
  const writes: Array<Record<string, unknown>> = [];
  const incoming: Array<string | null> = [];
  let reader: ((value: string | null) => void) | undefined;
  let closed = false;
  const socket: VoiceSocket = {
    read: () => {
      if (incoming.length) return Promise.resolve(incoming.shift()!);
      return closed ? Promise.resolve(null) : new Promise((resolve) => { reader = resolve; });
    },
    write: async (raw) => {
      if (typeof raw === "string") writes.push(JSON.parse(raw));
    },
    close: async () => {
      closed = true;
      reader?.(null);
      reader = undefined;
    },
  };
  return {
    socket,
    writes,
    push: (value) => {
      const raw = value === null ? null : JSON.stringify(value);
      if (reader) {
        const resolve = reader;
        reader = undefined;
        resolve(raw);
      } else incoming.push(raw);
    },
    get closed() { return closed; },
  };
}

function fixture(t: TestContext, initial: Record<string, unknown>) {
  const slots = new Map<string, string>([["voice", JSON.stringify(initial)]]);
  const vault: Vault = {
    get: (key) => slots.get(key) ?? "",
    set: (key, value) => { slots.set(key, value); },
    remove: (key) => { slots.delete(key); },
  };
  let audioState = "idle", captureMode = "idle", permission = "granted", wakeStarts = 0, permissionRequests = 0;
  const audio: VoiceAudioPort = {
    beginWake: () => 0,
    startWake: async () => {
      wakeStarts++;
      audioState = "running";
      captureMode = "kws";
      return true;
    },
    requestPermission: () => {
      permissionRequests++;
      return permission;
    },
    start: () => { audioState = "running"; },
    setCaptureMode: (mode) => { captureMode = mode; },
    playReadyCue: () => {},
    stop: () => { audioState = "idle"; captureMode = "idle"; },
    enqueue: () => {},
    clearPlayback: () => {},
    setMuted: () => {},
    drainCapture: () => [],
    status: () => ({
      state: audioState, permission, error: "", queuedPlaybackMs: 0,
      captureMode, wakeWord: "", kwsReady: true,
    }),
  };
  const sockets: SocketFixture[] = [];
  let previewInputCalls = 0;
  const connect = async () => {
    const socket = createSocket();
    sockets.push(socket);
    return socket.socket;
  };
  const runtime = {
    uiSessionId: "ui_voice_controller_test",
    tracer: NOOP_TRACER,
    voiceConversations: { load: () => [], save: () => {} },
    plugins: {
      setAiBridge: () => {},
      ambientVoiceContext: () => "",
      voiceTools: () => [],
      evaluateVoiceToolCall: async () => undefined,
      evaluateVoiceUserTurn: async () => undefined,
      assembleVoiceTurn: async () => ({ text: "", tools: [] }),
    },
    agent: { voiceConversationId: () => "voice-conversation", touchVoiceConversation: () => {} },
    home: { voiceHome: () => undefined },
    schedule: { voiceSchedule: () => undefined, isQuietHoursNow: () => false },
    redactSecrets: (text: string) => text,
  };
  const foregroundTask = {
    snapshot: () => ({ pending: false, status: "", reply: "" }),
  } as unknown as ForegroundTasks;
  const preferences = (): AppPreferences => ({
    language: "zh-CN", appearance: "light", wakeGuideDismissed: true, taskApprovalMode: "ask",
  });
  let signingIn = false;
  const views: VoiceView[] = [];
  const controller = new VoiceController({
    runtime: runtime as unknown as MobileRuntime,
    audio,
    vault,
    foregroundTask,
    preferences,
    publish: (view) => { views.push(view); },
    publishLevel: () => {},
    signingIn: () => signingIn,
    previewInput: async () => {
      previewInputCalls++;
      return new Uint8Array(640);
    },
    connect,
    onExpressionChange: () => {},
    report: () => {},
  });
  t.after(() => controller.close());
  return {
    controller,
    audio,
    sockets,
    views,
    wakeStarts: () => wakeStarts,
    permissionRequests: () => permissionRequests,
    setPermission: (value: string) => { permission = value; },
    setSigningIn: (value: boolean) => { signingIn = value; },
    setForeground: (active: boolean) => controller.setForeground(active, signingIn),
    setSpace: (space: "face" | "voice" | "other") => controller.setSpace(space, "zh-CN", signingIn),
    previewInputCalls: () => previewInputCalls,
  };
}

test("does not enter standby without a voice key in the voice space", async (t) => {
  const h = fixture(t, {});
  h.setForeground(true);
  h.setSpace("voice");
  await wait(25);
  assert.equal(h.controller.snapshot().state.phase, "idle");
  assert.equal(h.wakeStarts(), 0);
});

test("enters standby automatically with a configured key and granted permission", async (t) => {
  const h = fixture(t, { apiKey: "test-key" });
  h.setForeground(true);
  h.setSpace("voice");
  await wait(25);
  const view = h.controller.snapshot();
  assert.equal(view.state.phase, "standby");
  assert.equal(view.state.microphonePermission, "granted");
  assert.equal(view.state.error, "");
  assert.equal(h.wakeStarts(), 1);
});

test("recovers standby after the microphone permission is granted on foreground return", async (t) => {
  const h = fixture(t, { apiKey: "test-key" });
  h.setPermission("denied");
  h.setForeground(true);
  h.setSpace("voice");
  await wait(25);
  assert.equal(h.controller.snapshot().state.phase, "error");
  assert.equal(h.controller.snapshot().state.microphonePermission, "denied");
  assert.equal(h.wakeStarts(), 0);

  h.setPermission("granted");
  h.setForeground(true);
  await wait(25);
  const view = h.controller.snapshot();
  assert.equal(view.state.phase, "standby");
  assert.equal(view.state.microphonePermission, "granted");
  assert.equal(view.state.error, "");
  assert.equal(h.wakeStarts(), 1);
});

test("stops standby while signing in or outside available spaces and does not rebuild", async (t) => {
  const h = fixture(t, { apiKey: "test-key" });
  h.setForeground(true);
  h.setSpace("voice");
  await wait(25);
  assert.equal(h.controller.snapshot().state.phase, "standby");
  assert.equal(h.wakeStarts(), 1);

  h.setSpace("other");
  await wait(25);
  assert.equal(h.controller.snapshot().state.phase, "idle");
  assert.equal(h.wakeStarts(), 1);
  await assert.rejects(h.controller.control({ type: "end" }, false), (error: unknown) => {
    const failure = error as { stage?: string; code?: string };
    return failure.stage === "voice.foreground" && failure.code === "ERR_VOICE_INACTIVE";
  });

  h.setSpace("voice");
  await wait(25);
  assert.equal(h.controller.snapshot().state.phase, "standby");
  assert.equal(h.wakeStarts(), 2);

  h.setSigningIn(true);
  h.setForeground(true);
  await wait(25);
  assert.equal(h.controller.snapshot().state.phase, "idle");
  assert.equal(h.wakeStarts(), 2);
  await assert.rejects(h.controller.control({ type: "end" }, true), (error: unknown) => {
    const failure = error as { stage?: string; code?: string };
    return failure.stage === "voice.foreground" && failure.code === "ERR_VOICE_INACTIVE";
  });

  h.setSigningIn(false);
  h.setForeground(true);
  await wait(25);
  assert.equal(h.controller.snapshot().state.phase, "standby");
  assert.equal(h.wakeStarts(), 3);
});

test("ends a preview session when leaving the voice space and returns to standby", async (t) => {
  const h = fixture(t, { apiKeys: { moss: "test-key" }, providerId: "moss" });
  h.setForeground(true);
  h.setSpace("voice");
  await wait(25);
  assert.equal(h.controller.snapshot().state.phase, "standby");
  assert.equal(h.wakeStarts(), 1);

  await h.controller.control({ type: "preview", voiceId: "" }, false);
  assert.equal(h.previewInputCalls(), 1);
  assert.equal(h.sockets.length, 1);
  assert.equal(h.sockets[0].writes[0]?.action, "attach_session");
  assert.equal(h.controller.snapshot().state.purpose, "preview");

  h.setSpace("face");
  await wait(45);
  const view = h.controller.snapshot();
  assert.equal(view.state.purpose, undefined);
  assert.equal(view.state.phase, "standby");
  assert.equal(view.state.error, "");
  assert.equal(h.wakeStarts(), 2);
});

test("does not re-prompt a cancelled microphone permission until an explicit retry", async (t) => {
  const h = fixture(t, { apiKey: "test-key" });
  h.setPermission("cancelled");
  h.setForeground(true);
  h.setSpace("voice");
  await wait(25);
  assert.equal(h.controller.snapshot().state.phase, "error");
  assert.equal(h.controller.snapshot().state.microphonePermission, "cancelled");
  assert.equal(h.permissionRequests(), 0);

  h.setSpace("other");
  await wait(15);
  h.setSpace("voice");
  await wait(25);
  assert.equal(h.controller.snapshot().state.phase, "error");
  assert.equal(h.controller.snapshot().state.microphonePermission, "cancelled");
  assert.equal(h.permissionRequests(), 0);

  await h.controller.control({ type: "retryWake" }, false);
  assert.equal(h.permissionRequests(), 1);
});

test("does not issue duplicate microphone permission requests while one is pending", async (t) => {
  const h = fixture(t, {});
  h.setPermission("undetermined");
  h.setForeground(true);
  h.setSpace("voice");
  await wait(10);

  await h.controller.control({ type: "retryWake" }, false);
  assert.equal(h.permissionRequests(), 1);
  assert.equal(h.controller.snapshot().state.microphonePermissionPending, true);
  await h.controller.control({ type: "retryWake" }, false);
  assert.equal(h.permissionRequests(), 1);

  h.setPermission("granted");
  await wait(280);
  const view = h.controller.snapshot();
  assert.equal(view.state.microphonePermission, "granted");
  assert.equal(view.state.microphonePermissionPending, false);
});

test("live start waits for undetermined permission and retries after grant", async (t) => {
  const h = fixture(t, { apiKey: "test-key" });
  h.setPermission("granted");
  h.setForeground(true);
  h.setSpace("voice");
  await wait(25);
  h.controller.voice.stop();

  h.setPermission("undetermined");
  await h.controller.voice.start();
  assert.equal(h.controller.snapshot().state.phase, "permission");
  assert.equal(h.controller.snapshot().state.microphonePermissionPending, true);
  const requestsAfterStart = h.permissionRequests();

  h.setPermission("granted");
  await wait(280);
  const view = h.controller.snapshot();
  assert.equal(view.state.phase, "connecting");
  assert.equal(view.state.microphonePermission, "granted");
  assert.equal(view.state.microphonePermissionPending, false);
  assert.equal(h.permissionRequests(), requestsAfterStart);
  assert.equal(h.sockets.length, 1);
  assert.equal(h.sockets[0].writes[0]?.type, "session.create");
});

test("foreground and space changes keep a live start waiting for microphone permission", async (t) => {
  const h = fixture(t, { apiKey: "test-key" });
  h.setPermission("granted");
  h.setForeground(true);
  h.setSpace("voice");
  await wait(25);
  h.controller.voice.stop();

  h.setPermission("undetermined");
  await h.controller.voice.start();
  assert.equal(h.controller.snapshot().state.phase, "permission");
  const requestsAfterStart = h.permissionRequests();

  h.setPermission("granted");
  h.setForeground(true);
  h.setSpace("voice");
  await wait(280);
  const view = h.controller.snapshot();
  assert.equal(view.state.phase, "connecting");
  assert.equal(view.state.microphonePermission, "granted");
  assert.equal(view.state.microphonePermissionPending, false);
  assert.equal(h.permissionRequests(), requestsAfterStart);
  assert.equal(h.sockets.length, 1);
  assert.equal(h.sockets[0].writes[0]?.type, "session.create");
});

test("stopping standby refreshes the native microphone permission snapshot", async (t) => {
  const h = fixture(t, { apiKey: "test-key" });
  h.setForeground(true);
  h.setSpace("voice");
  await wait(25);
  assert.equal(h.controller.snapshot().state.phase, "standby");
  assert.equal(h.controller.snapshot().state.microphonePermission, "granted");

  h.setPermission("denied");
  h.setSpace("other");
  await wait(15);
  assert.equal(h.controller.snapshot().state.phase, "idle");
  assert.equal(h.controller.snapshot().state.microphonePermission, "denied");
});

test("network failures keep their visible error across unrelated foreground reconciliation", async (t) => {
  const h = fixture(t, { apiKey: "test-key" });
  h.setForeground(true);
  h.setSpace("voice");
  await wait(25);
  h.controller.voice.stop();

  await h.controller.voice.start();
  assert.equal(h.controller.snapshot().state.phase, "connecting");
  h.sockets[0].push(null);
  await wait(45);
  const failed = h.controller.snapshot().state;
  assert.equal(failed.phase, "error");
  assert.match(failed.error, /websocket\.read/);

  h.setForeground(true);
  h.setSpace("voice");
  await wait(25);
  assert.equal(h.controller.snapshot().state.phase, "error");
  assert.equal(h.controller.snapshot().state.error, failed.error);

  await h.controller.control({ type: "retryWake" }, false);
  await wait(25);
  assert.equal(h.controller.snapshot().state.phase, "standby");
  assert.equal(h.controller.snapshot().state.error, "");
});

test("does not publish a stale live phase when permission changed before teardown", async (t) => {
  const h = fixture(t, { apiKeys: { moss: "test-key" }, providerId: "moss" });
  h.setForeground(true);
  h.setSpace("voice");
  await wait(25);
  assert.equal(h.controller.snapshot().state.phase, "standby");

  await h.controller.control({ type: "preview", voiceId: "" }, false);
  assert.equal(h.controller.snapshot().state.purpose, "preview");
  const mark = h.views.length;
  h.setPermission("denied");
  h.setSpace("face");
  await wait(45);
  const changed = h.views.slice(mark);
  assert.ok(changed.length > 0);
  for (const view of changed) {
    assert.ok(!["connecting", "listening", "speaking"].includes(view.state.phase),
      `published stale live phase ${view.state.phase}`);
  }
  const final = h.controller.snapshot().state;
  assert.equal(final.phase, "idle");
  assert.equal(final.microphonePermission, "denied");
});
