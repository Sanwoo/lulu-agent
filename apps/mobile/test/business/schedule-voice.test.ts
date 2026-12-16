import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { ScheduleEngine } from "@lulu/runtime/schedule";
import { SqliteRuntimeStore } from "@lulu/runtime/storage";
import { createOpenAiRealtimeProtocol } from "@lulu/runtime/voice";
import { VoiceRuntime, type VoiceAudioPort, type VoiceSocket } from "../../business/voice/index.js";
import { wait } from "../helpers/async.js";
import { createMemoryVault } from "../helpers/factories.js";
import { waitForCondition } from "../helpers/schedule.js";

test("VoiceRuntime enforces real-time 3-point quiet-hours suppression across 22:59 -> 23:00 boundary", async () => {
  class QuietTestSocket implements VoiceSocket {
    writes: any[] = [];
    private reader?: (val: string | null) => void;
    private queue: Array<string | null> = [];
    read(): Promise<string | null> {
      return this.queue.length
        ? Promise.resolve(this.queue.shift()!)
        : new Promise((resolve) => {
            this.reader = resolve;
          });
    }
    async write(raw: string | Uint8Array) {
      if (typeof raw === "string") this.writes.push(JSON.parse(raw));
    }
    async close() {
      this.push(null);
    }
    push(val: unknown) {
      const encoded = val === null ? null : JSON.stringify(val);
      if (this.reader) {
        const r = this.reader;
        this.reader = undefined;
        r(encoded);
      } else {
        this.queue.push(encoded);
      }
    }
  }

  const db = new DatabaseSync(":memory:");
  const store = new SqliteRuntimeStore(db);
  const nowRef = { value: new Date(2026, 10, 22, 22, 59, 0) }; // 22:59 local
  const engine = new ScheduleEngine({
    store,
    now: () => nowRef.value,
    getExecutor: () => undefined,
  });
  engine.addQuietHoursWindow({
    id: "night",
    startMinute: 23 * 60,
    endMinute: 8 * 60,
    enabled: true,
  });
  engine.setQuietHoursEnabled(true);

  const vault = createMemoryVault({
    model: JSON.stringify({ credentials: { openai: { type: "api_key", key: "k" } } }),
    voice: JSON.stringify({ providerId: "openai" }),
  });

  let clearCount = 0;
  const audio: VoiceAudioPort = {
    requestPermission: () => "granted",
    start: () => {},
    beginWake: () => 0,
    startWake: async () => true,
    stop: () => {},
    enqueue: () => {},
    clearPlayback: () => {
      clearCount++;
    },
    setMuted: () => {},
    setCaptureMode: () => {},
    playReadyCue: () => {},
    drainCapture: () => [],
    status: () => ({
      state: "running",
      permission: "granted",
      error: "",
      queuedPlaybackMs: 0,
      captureMode: "conversation",
      wakeWord: "",
      kwsReady: true,
    }),
  };

  const sockets: QuietTestSocket[] = [];
  const voice = new VoiceRuntime({
    vault,
    audio,
    canAutoStandby: () => false,
    protocol: createOpenAiRealtimeProtocol({ model: "gpt-realtime" }),
    connect: async () => {
      const sock = new QuietTestSocket();
      sockets.push(sock);
      return sock;
    },
    onState: () => {},
    requestTask: async () => "ok",
    schedule: () => engine,
    isQuietHoursNow: () => engine.isQuietHoursNow(),
  });

  try {
    // --- Point 1: VoiceRuntime.speak() suppresses BEFORE starting session when already 23:00 ---
    nowRef.value = new Date(2026, 10, 22, 23, 0, 0);
    assert.equal(engine.isQuietHoursNow(), true);
    const point1 = await voice.speak({
      spokenText: "PR #101 构建成功",
      contextNote: "定时检查结果: PR #101 CI 已全部通过",
      respectQuietHours: true,
    });
    assert.deepEqual(point1, {
      completed: false,
      interruptedReason: "quiet_hours_suppressed",
    });
    assert.equal(sockets.length, 0, "Point 1 must suppress before opening a session");

    // Verify suppressed contextNote from Point 1 reaches subsequent voice session handshake
    nowRef.value = new Date(2026, 10, 22, 22, 59, 0);
    await voice.start();
    await waitForCondition(() => sockets.length === 1);
    const sockAfterPoint1 = sockets[0]!;
    assert.match(
      String(sockAfterPoint1.writes[0]?.session?.instructions ?? ""),
      /PR #101 CI 已全部通过/,
    );
    sockAfterPoint1.push({ type: "session.created" });
    sockAfterPoint1.push({ type: "session.updated", session: { id: "s0" } });
    await wait(15);
    voice.endSession();
    await wait(15);

    // --- Point 2: speak() initiated at 22:59, flips to 23:00 before session.updated flush ---
    nowRef.value = new Date(2026, 10, 22, 22, 59, 30);
    assert.equal(engine.isQuietHoursNow(), false);
    const point2Promise = voice.speak({
      spokenText: "Codex 云端任务完成",
      contextNote: "定时检查结果: Codex 云端任务已完成",
      delivery: "when_idle",
      respectQuietHours: true,
    });
    await waitForCondition(() => sockets.length === 2);
    const sock = sockets[1]!;

    // Test Fix #4: quiet-suppressed notice arriving AFTER handshake while phase === "connecting"
    nowRef.value = new Date(2026, 10, 22, 23, 0, 0);
    const duringConnectPromise = voice.speak({
      spokenText: "连接期静默提醒",
      contextNote: "定时检查结果: 连接中静默更新",
      delivery: "when_idle",
      respectQuietHours: true,
    });
    assert.equal(sock.writes.length, 1);

    // Emit session_ready -> pendingNotices flush AND pendingInstructionSync must sync "连接中静默更新"
    sock.push({ type: "session.created" });
    sock.push({ type: "session.updated", session: { id: "s1" } });
    const [point2, duringConnect] = await Promise.all([point2Promise, duringConnectPromise]);
    assert.deepEqual(point2, {
      completed: false,
      interruptedReason: "quiet_hours_suppressed",
    });
    assert.deepEqual(duringConnect, {
      completed: false,
      interruptedReason: "quiet_hours_suppressed",
    });
    assert.ok(
      !sock.writes.some(
        (frame) =>
          frame.type === "conversation.item.create" &&
          (JSON.stringify(frame).includes("Codex 云端任务完成") ||
            JSON.stringify(frame).includes("连接期静默提醒")),
      ),
      "Point 2 must not encode suppressed speech over socket",
    );
    await waitForCondition(() =>
      sock.writes.some(
        (frame, index) =>
          index > 0 &&
          frame.type === "session.update" &&
          String(frame.session?.instructions ?? "").includes("连接中静默更新"),
      ),
    );

    // --- Point 3: Enqueued while idle check is blocked at 22:59 during active turn; flips to 23:00 before flushNoticeIfIdle ---
    nowRef.value = new Date(2026, 10, 22, 22, 59, 45);
    // Re-enter active turn
    sock.push({ type: "response.created", response: { id: "resp_busy" } });
    await wait(15);

    const point3Results: Array<{ completed: boolean; interruptedReason?: string }> = [];
    voice.enqueueNotice({
      id: "notice_point_3",
      spokenText: "第三次后台复查完成",
      contextNote: "定时检查结果: 第三次复查有新评论",
      delivery: "when_idle",
      respectQuietHours: true,
      onResult: (res) => point3Results.push(res),
    });

    // Advance into quiet hours BEFORE response.done triggers flushNoticeIfIdle()
    nowRef.value = new Date(2026, 10, 22, 23, 0, 5);
    const clearBeforePoint3 = clearCount;
    sock.push({ type: "response.done", response: { id: "resp_busy", status: "completed" } });
    await waitForCondition(() => point3Results.length === 1);
    assert.deepEqual(point3Results[0], {
      completed: false,
      interruptedReason: "quiet_hours_suppressed",
    });
    assert.ok(clearCount > clearBeforePoint3, "Point 3 must clear playback cleanly");
    assert.ok(
      !sock.writes.some((frame) => JSON.stringify(frame).includes("第三次后台复查完成")),
      "Point 3 must suppress before encodeProactiveSpeech",
    );
    assert.ok(
      sock.writes.some(
        (frame) =>
          frame.type === "session.update" &&
          String(frame.session?.instructions ?? "").includes("第三次复查有新评论"),
      ),
      "Point 3 must update contextNote for later voice conversation",
    );

    // Notices without respectQuietHours: true still speak even during quiet hours
    const unthrottledResults: Array<{ completed: boolean; interruptedReason?: string }> = [];
    voice.enqueueNotice({
      id: "notice_unthrottled",
      spokenText: "手动触发播报",
      delivery: "when_idle",
      respectQuietHours: false,
      onResult: (res) => unthrottledResults.push(res),
    });
    await waitForCondition(() =>
      sock.writes.some((frame) => JSON.stringify(frame).includes("手动触发播报")),
    );
    sock.push({ type: "response.done", response: { id: "resp_unthrottled", status: "completed" } });
    await waitForCondition(() => unthrottledResults.length === 1);
    assert.deepEqual(unthrottledResults[0], { completed: true });
  } finally {
    voice.close();
    await engine.close();
    store.close();
  }
});
