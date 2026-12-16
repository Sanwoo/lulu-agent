import assert from "node:assert/strict";
import { test } from "node:test";
import { VoiceRuntime } from "../../business/voice/runtime.js";
import { LiveVoiceSession } from "../../business/voice/live-session.js";
import { NoticeQueue } from "../../business/voice/notice-queue.js";
import { createDoubaoDuplexV3Protocol } from "../../business/voice/protocol.js";
import type {
  VoiceAudioPort,
  VoiceProactiveNotice,
  VoiceSocket,
} from "../../business/voice/types.js";
import { wait, waitFor as waitForPredicate } from "../helpers/async.js";

const waitFor = (condition: () => boolean, message: string): Promise<void> =>
  waitForPredicate(condition, 2_000, { message });

function memoryVault(entries: Record<string, string> = {}) {
  const slots = new Map(Object.entries(entries));
  return {
    get: (key: string) => slots.get(key) ?? "",
    set: (key: string, value: string) => {
      slots.set(key, value);
    },
    remove: (key: string) => {
      slots.delete(key);
    },
  };
}

function createAudio(): VoiceAudioPort {
  let state = "idle";
  return {
    beginWake: () => 0,
    startWake: async () => true,
    requestPermission: () => "granted",
    start: () => {
      state = "running";
    },
    stop: () => {
      state = "idle";
    },
    enqueue: () => {},
    clearPlayback: () => {},
    setMuted: () => {},
    setCaptureMode: () => {
      state = "running";
    },
    playReadyCue: () => {},
    drainCapture: () => [],
    status: () => ({
      state,
      permission: "granted",
      error: "",
      queuedPlaybackMs: 0,
      captureMode: state === "running" ? "conversation" : "idle",
      wakeWord: "",
      kwsReady: true,
    }),
  };
}

class MockSocket implements VoiceSocket {
  readonly writes: Array<Record<string, unknown>> = [];
  private reader?: (value: string | null) => void;
  private readonly queue: Array<string | null> = [];
  private closed = false;

  read(): Promise<string | null> {
    if (this.queue.length) return Promise.resolve(this.queue.shift()!);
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
      return;
    }
    this.queue.push(raw);
  }
}

function settlementLog() {
  const settled: Array<{ id: string; reason: string }> = [];
  const record =
    (id: string) =>
    (result: { readonly completed: boolean; readonly interruptedReason?: string }) => {
      settled.push({ id, reason: result.interruptedReason ?? String(result.completed) });
    };
  return { settled, record };
}

function notice(
  id: string,
  record: (result: { readonly completed: boolean; readonly interruptedReason?: string }) => void,
  extra: Partial<VoiceProactiveNotice> = {},
): VoiceProactiveNotice {
  return { id, spokenText: `notice ${id}`, onResult: record, ...extra };
}

async function openRuntimeSession(
  runtime: VoiceRuntime,
  sockets: MockSocket[],
): Promise<MockSocket> {
  await runtime.start();
  await waitFor(() => sockets.length > 0, "runtime did not open a socket");
  const socket = sockets.at(-1)!;
  socket.push({ type: "session.created" });
  await waitFor(() => runtime.snapshot().phase === "listening", "session did not become ready");
  return socket;
}

function createRuntimeHarness(quiet?: { value: boolean }) {
  const sockets: MockSocket[] = [];
  const runtime = new VoiceRuntime({
    vault: memoryVault({
      voice: JSON.stringify({ apiKey: "test-voice-key" }),
    }),
    audio: createAudio(),
    canAutoStandby: () => false,
    connect: async () => {
      const socket = new MockSocket();
      sockets.push(socket);
      return socket;
    },
    onState: () => {},
    isQuietHoursNow: quiet ? () => quiet.value : undefined,
  });
  return { runtime, sockets };
}

test("notice queue keeps FIFO at cap, prioritizes interrupts, and supports transfer/restore", () => {
  const { settled, record } = settlementLog();
  const queue = new NoticeQueue(3, 0, (item, reason) => {
    settled.push({ id: item.id, reason });
  });
  for (const id of ["a", "b", "c"]) {
    queue.enqueue(notice(id, record(id)));
  }
  queue.enqueue(notice("urgent", record("urgent"), { delivery: "interrupt" }));

  assert.deepEqual(settled, [{ id: "a", reason: "queue_overflow" }]);
  assert.equal(queue.size, 3);
  assert.equal(queue.dequeue()?.id, "urgent");
  queue.restore(notice("urgent", record("urgent")));
  assert.deepEqual(queue.takeAll().map((item) => item.id), ["urgent", "b", "c"]);
  assert.equal(queue.size, 0);
  assert.deepEqual(settled, [{ id: "a", reason: "queue_overflow" }]);
});

test("notice queue dedupes by id with its own seen-id capacity", () => {
  const { settled, record } = settlementLog();
  const queue = new NoticeQueue(10, 2, (item, reason) => {
    settled.push({ id: item.id, reason });
  });

  for (const id of ["a", "b", "c"]) queue.enqueue(notice(id, record(id)));
  queue.enqueue(notice("c", record("c_duplicate")));
  queue.enqueue(notice("a", record("a_retry")));

  assert.deepEqual(settled, [{ id: "c", reason: "duplicate_notice_id" }]);
  assert.deepEqual(queue.takeAll().map((item) => item.id), ["a", "b", "c", "a"]);
});

test("notice queue cancel and clear settle each notice exactly once", () => {
  const { settled, record } = settlementLog();
  const queue = new NoticeQueue(2, 0, (item, reason) => {
    settled.push({ id: item.id, reason });
  });
  const first = notice("first", record("first"));
  const second = notice("second", record("second"));
  queue.enqueue(first);
  queue.enqueue(second);

  assert.equal(queue.cancel(first), true);
  assert.equal(queue.cancel(first), false);
  assert.equal(queue.size, 1);
  queue.clear("session_disposed");
  queue.clear("runtime_closed");

  assert.deepEqual(settled, [
    { id: "first", reason: "speech_cancelled" },
    { id: "second", reason: "session_disposed" },
  ]);

  const third = notice("third", record("third"));
  queue.enqueue(third);
  queue.dequeue();
  queue.restore(third);
  queue.clear("runtime_closed");
  assert.deepEqual(settled.at(-1), { id: "third", reason: "runtime_closed" });
  assert.equal(settled.length, 3);
});

test("runtime persistent notices stop at 16, evict oldest first, and settle once on close", () => {
  const { settled, record } = settlementLog();
  const { runtime } = createRuntimeHarness();

  for (let index = 1; index <= 17; index += 1) {
    runtime.enqueueNotice(notice(`runtime_${index}`, record(`runtime_${index}`)));
  }

  assert.deepEqual(settled, [{ id: "runtime_1", reason: "queue_overflow" }]);
  runtime.close();

  assert.deepEqual(
    settled.slice(1).map((item) => item.id),
    Array.from({ length: 16 }, (_, index) => `runtime_${index + 2}`),
  );
  assert.ok(settled.slice(1).every((item) => item.reason === "runtime_closed"));
  assert.equal(settled.length, 17);
});

test("runtime settles callback notices from an ended or stopped session with distinct reasons", async () => {
  const { settled, record } = settlementLog();
  const { runtime, sockets } = createRuntimeHarness();
  const socket = await openRuntimeSession(runtime, sockets);

  socket.push({ type: "response.created", response: { id: "busy_end" } });
  await wait(10);
  runtime.enqueueNotice(notice("ended_notice", record("ended_notice")));
  runtime.endSession();
  assert.deepEqual(settled, [{ id: "ended_notice", reason: "session_ended" }]);

  const nextSocket = await openRuntimeSession(runtime, sockets);
  nextSocket.push({ type: "response.created", response: { id: "busy_stop" } });
  await wait(10);
  runtime.enqueueNotice(notice("stopped_notice", record("stopped_notice")));
  runtime.stop();
  assert.deepEqual(settled, [
    { id: "ended_notice", reason: "session_ended" },
    { id: "stopped_notice", reason: "session_stopped" },
  ]);

  runtime.close();
  assert.equal(settled.length, 2);
});

test("runtime applies quiet hours when restoring its persistent queue", async () => {
  const quiet = { value: true };
  const { settled, record } = settlementLog();
  const { runtime, sockets } = createRuntimeHarness(quiet);
  runtime.enqueueNotice(
    notice("quiet_pending", record("quiet_pending"), {
      contextNote: "[Quiet receipt]",
      respectQuietHours: true,
    }),
  );

  await runtime.start();
  await waitFor(() => sockets.length === 1, "runtime did not open a socket");
  const socket = sockets[0]!;
  socket.push({ type: "session.created" });
  await waitFor(() => settled.length === 1, "quiet notice was not settled");

  assert.deepEqual(settled, [{ id: "quiet_pending", reason: "quiet_hours_suppressed" }]);
  assert.ok(
    !socket.writes.some(
      (frame) =>
        frame.type === "speech_text_buffer.commit" &&
        String(frame.text).includes("notice quiet_pending"),
    ),
    "quiet notice was spoken",
  );
  assert.ok(
    socket.writes.some((frame) => {
      const session = frame.session as { instructions?: string } | undefined;
      return String(session?.instructions ?? "").includes("[Quiet receipt]");
    }),
    "quiet notice did not reach the session context note",
  );

  runtime.close();
  assert.equal(settled.length, 1);
});

function createLiveSession(options: {
  isQuietHoursNow?: () => boolean;
} = {}) {
  const audio = createAudio();
  const session = new LiveVoiceSession({
    apiKey: "test-voice-key",
    voiceId: "test-voice",
    initialLanguage: "zh-CN",
    fromWakeWord: false,
    protocol: createDoubaoDuplexV3Protocol(),
    audio,
    connect: async () => {
      throw new Error("this fixture never connects");
    },
    isQuietHoursNow: options.isQuietHoursNow,
    onStatePatch: () => {},
    onSessionComplete: () => {},
    onSessionError: () => {},
  });
  return session;
}

test("live session queue keeps FIFO, dedupes ids, cancels queued notices, and settles each once", () => {
  const { settled, record } = settlementLog();
  const session = createLiveSession();
  const queued: VoiceProactiveNotice[] = [];

  for (let index = 1; index <= 9; index += 1) {
    const next = notice(`session_${index}`, record(`session_${index}`));
    queued.push(next);
    session.enqueueNotice(next);
  }
  session.enqueueNotice(notice("session_9", record("session_9")));
  session.cancelNotice(queued[4]!);

  assert.deepEqual(session.takePendingNotices().map((item) => item.id), [
    "session_2",
    "session_3",
    "session_4",
    "session_6",
    "session_7",
    "session_8",
    "session_9",
  ]);
  assert.deepEqual(
    settled,
    [
      { id: "session_1", reason: "queue_overflow" },
      { id: "session_9", reason: "duplicate_notice_id" },
      { id: "session_5", reason: "speech_cancelled" },
    ],
  );

  session.dispose("immediate");
  assert.equal(settled.length, 3);
});

test("live session keeps exactly 128 seen ids and still caps the playable queue at 8", () => {
  const { settled, record } = settlementLog();
  const session = createLiveSession();

  for (let index = 1; index <= 128; index += 1) {
    session.enqueueNotice(notice(`seen_${index}`, record(`seen_${index}`)));
  }
  session.enqueueNotice(notice("seen_1", record("seen_1_duplicate")));
  session.enqueueNotice(notice("seen_129", record("seen_129")));
  session.enqueueNotice(notice("seen_1", record("seen_1_reaccepted")));
  session.enqueueNotice(notice("seen_3", record("seen_3_duplicate")));

  assert.equal(session.takePendingNotices().length, 8);
  assert.deepEqual(
    settled.filter((item) => item.reason === "duplicate_notice_id"),
    [
      { id: "seen_1_duplicate", reason: "duplicate_notice_id" },
      { id: "seen_3_duplicate", reason: "duplicate_notice_id" },
    ],
  );
  assert.ok(!settled.some((item) => item.id === "seen_1_reaccepted"));

  session.dispose("immediate");
  const ids = settled.map((item) => item.id);
  assert.equal(new Set(ids).size, ids.length, "a notice was settled more than once");
});

test("live session quiet hours suppress admission without consuming the id", () => {
  const { settled, record } = settlementLog();
  const quiet = { value: true };
  const session = createLiveSession({ isQuietHoursNow: () => quiet.value });

  session.enqueueNotice(
    notice("quiet_session", record("quiet_session"), { respectQuietHours: true }),
  );
  assert.deepEqual(session.takePendingNotices(), []);
  assert.deepEqual(settled, [
    { id: "quiet_session", reason: "quiet_hours_suppressed" },
  ]);

  quiet.value = false;
  session.enqueueNotice(
    notice("quiet_session", record("quiet_session_retry"), { respectQuietHours: true }),
  );
  quiet.value = true;
  session.enqueueNotice(
    notice("quiet_session", record("quiet_session_duplicate"), { respectQuietHours: true }),
  );

  assert.deepEqual(session.takePendingNotices().map((item) => item.id), ["quiet_session"]);
  assert.deepEqual(settled.slice(1), [
    { id: "quiet_session_duplicate", reason: "duplicate_notice_id" },
  ]);

  session.dispose("immediate");
  assert.equal(settled.length, 2);
});

test("live session interrupt notices enter ahead of waiting notices", () => {
  const { record } = settlementLog();
  const session = createLiveSession();

  session.enqueueNotice(notice("first", record("first")));
  session.enqueueNotice(notice("second", record("second")));
  session.enqueueNotice(
    notice("urgent", record("urgent"), { delivery: "interrupt" }),
  );

  assert.deepEqual(session.takePendingNotices().map((item) => item.id), [
    "urgent",
    "first",
    "second",
  ]);
  session.dispose("immediate");
});

test("live session dispose settles active and queued notices exactly once", () => {
  const { settled, record } = settlementLog();
  const session = createLiveSession();

  session.enqueueNotice(notice("queued_a", record("queued_a")));
  session.enqueueNotice(notice("queued_b", record("queued_b")));

  session.dispose("immediate");
  session.dispose("graceful");

  assert.deepEqual(settled, [
    { id: "queued_a", reason: "session_disposed" },
    { id: "queued_b", reason: "session_disposed" },
  ]);
});
