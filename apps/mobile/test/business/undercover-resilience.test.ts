import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { UndercoverRuleError } from "../../business/plugins/builtin/undercover/engine.js";
import { undercoverDefinition } from "../../business/plugins/builtin/undercover/plugin.js";
import { UndercoverSpeechCoordinator } from "../../business/plugins/builtin/undercover/speech-coordinator.js";
import { DEFAULT_UNDERCOVER_RULES } from "../../business/plugins/builtin/undercover/setup.js";
import {
  UNDERCOVER_PLUGIN_ID,
  type UndercoverCommand,
  type UndercoverPublicState,
} from "../../shared/plugin-public/undercover.js";
import { LanRoomBroker, createLanRoomCapability } from "../../business/capabilities/lan-room.js";
import { FakeNativeLanRoomPort, readUndercoverState, sendUndercoverCommand } from "../helpers/undercover.js";
import type { PluginAiCapability } from "../../business/plugins/core/contracts.js";
import { PluginHost } from "../../business/plugins/core/host.js";
function speechAi(
  speak: (options: { spokenText: string; signal?: AbortSignal }) => Promise<{ completed: boolean; interruptedReason?: string }>,
): PluginAiCapability {
  // 语音协调器只依赖 speak，其余能力由宿主实现；单元测试只替身所需方法。
  return { speak } as unknown as PluginAiCapability;
}

test("speech coordinator retries transient failures once, degrades to subtitles on interruption, and honors mute/replay", async () => {
  const calls: Array<{ text: string; signal?: AbortSignal }> = [];
  const failures: Array<{ stage: string; code: string; reason: string }> = [];
  let attempts = 0;

  const coordinator = new UndercoverSpeechCoordinator({
    pluginId: UNDERCOVER_PLUGIN_ID,
    isPaused: () => false,
    sleep: async () => {},
    onStatusChange: () => {},
    onSpeechFailure: failure => failures.push({ stage: failure.stage, code: String(failure.code), reason: failure.reason }),
    ai: speechAi(async ({ spokenText, signal }) => {
      calls.push({ text: spokenText, ...(signal ? { signal } : {}) });
      attempts += 1;
      if (attempts === 1) throw new Error("socket hang up");
      return { completed: true };
    }),
  });

  await coordinator.speakSequential({ text: "第一句播报" });
  assert.equal(calls.length, 2, "transient failures must be retried exactly once");
  assert.equal(calls[0]?.text, "第一句播报");
  assert.equal(coordinator.status().degradedToSubtitles, false);
  assert.equal(coordinator.status().lastSpokenText, "第一句播报");
  assert.deepEqual(failures, [], "a successful retry must not report a speech failure");

  const interruptCalls: string[] = [];
  const interruptedFailures: Array<{ code: string; reason: string }> = [];
  const interrupting = new UndercoverSpeechCoordinator({
    pluginId: UNDERCOVER_PLUGIN_ID,
    isPaused: () => false,
    sleep: async () => {},
    onStatusChange: () => {},
    onSpeechFailure: failure => interruptedFailures.push({ code: String(failure.code), reason: failure.reason }),
    ai: speechAi(async ({ spokenText }) => {
      interruptCalls.push(spokenText);
      return { completed: false, interruptedReason: "barge_in" };
    }),
  });
  await interrupting.speakSequential({ text: "被打断" });
  assert.equal(interruptCalls.length, 1, "non-retryable interruptions must not be retried");
  assert.equal(interrupting.status().degradedToSubtitles, true);
  assert.equal(interrupting.status().lastInterruptedReason, "barge_in");
  assert.deepEqual(interruptedFailures, [{ code: "ERR_UNDERCOVER_SPEECH_INTERRUPTED", reason: "barge_in" }]);

  const mutedCalls: string[] = [];
  const muted = new UndercoverSpeechCoordinator({
    pluginId: UNDERCOVER_PLUGIN_ID,
    isPaused: () => false,
    sleep: async () => {},
    onStatusChange: () => {},
    ai: speechAi(async ({ spokenText }) => { mutedCalls.push(spokenText); return { completed: true }; }),
  });
  muted.setMutedByHost(true);
  await muted.speakSequential({ text: "静音下的字幕" });
  assert.equal(mutedCalls.length, 0);
  assert.equal(muted.status().lastSpokenText, "静音下的字幕");
  await assert.rejects(
    () => muted.replayLast(false),
    (error: unknown) => error instanceof UndercoverRuleError && error.code === "ERR_UNDERCOVER_VOICE_MUTED",
  );

  const noSpeech = new UndercoverSpeechCoordinator({
    pluginId: UNDERCOVER_PLUGIN_ID,
    isPaused: () => false,
    sleep: async () => {},
    onStatusChange: () => {},
  });
  await assert.rejects(
    () => noSpeech.replayLast(false),
    (error: unknown) => error instanceof UndercoverRuleError && error.code === "ERR_NO_UNDERCOVER_SPEECH",
  );

  // epoch 过期后，已经排队的旧台词不得再触发语音。
  let releaseSleep: (() => void) | undefined;
  const gatedCalls: string[] = [];
  const gated = new UndercoverSpeechCoordinator({
    pluginId: UNDERCOVER_PLUGIN_ID,
    isPaused: () => false,
    sleep: () => new Promise<void>(resolve => { releaseSleep = resolve; }),
    onStatusChange: () => {},
    ai: speechAi(async ({ spokenText }) => { gatedCalls.push(spokenText); return { completed: true }; }),
  });
  const task = gated.speakSequential({ text: "过期台词", dealing: "seat" });
  gated.bumpEpoch();
  releaseSleep?.();
  await task;
  assert.equal(gatedCalls.length, 0, "bumping the epoch must discard queued speech");
});

test("plugin survives background/foreground, keeps seat tokens, and rebinds the LAN room", async () => {
  const nativeLan = new FakeNativeLanRoomPort();
  const lanBroker = new LanRoomBroker();
  lanBroker.attachNativePort(nativeLan);
  const spoken: string[] = [];
  const db = new DatabaseSync(":memory:");
  const host = new PluginHost(
    db,
    [undercoverDefinition({ sleep: async () => {}, speakerTickMs: 0 })],
    {
      createLanCapability: (manifest, scope) => createLanRoomCapability(manifest, scope, lanBroker),
      aiBridge: {
        speak: async ({ spokenText }) => {
          spoken.push(spokenText);
          return { completed: true };
        },
      },
    },
  );

  try {
    await host.startPlugin(UNDERCOVER_PLUGIN_ID);
    await sendUndercoverCommand(host, { type: "update_rules", patch: { surfaceMode: "lan_companion", playerCount: 6, undercoverCount: 1, blankCount: 0 } });
    await sendUndercoverCommand(host, { type: "open_lobby" });
    const roomId = [...nativeLan.rooms.keys()][0]!;
    const claim = await nativeLan.simulateHttp(roomId, { method: "POST", path: "/api/claim", body: { seat: 1 } });
    assert.equal(claim.status, 200);
    const token = claim.json.seatToken;

    await sendUndercoverCommand(host, { type: "start_match" });
    assert.equal(readUndercoverState(host).phase, "dealing");
    assert.equal(readUndercoverState(host).lan.claimedSeats.length, 1);
    assert.equal(spoken.at(-1), "请依次查看自己的词。", "start_match must announce dealing");

    host.setForegroundActive(false);
    lanBroker.setForegroundActive(false);
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(nativeLan.rooms.size, 0, "backgrounding must close LAN rooms");
    assert.equal(readUndercoverState(host).lan.active, false);
    assert.equal(readUndercoverState(host).dealingReveal, null);

    host.setForegroundActive(true);
    lanBroker.setForegroundActive(true);
    await new Promise(resolve => setTimeout(resolve, 20));
    const state = readUndercoverState(host);
    assert.equal(state.lan.active, true);
    assert.equal(state.lan.port, 43120, "foreground rebind must reuse the previous port");
    assert.deepEqual(state.lan.claimedSeats, [1]);
    assert.equal(nativeLan.rooms.size, 1);

    const reopened = await nativeLan.simulateHttp([...nativeLan.rooms.keys()][0]!, {
      method: "POST",
      path: "/api/state",
      body: { seat: 1, token },
    });
    assert.equal(reopened.status, 200, "the original seat token must survive a LAN rebind");
    assert.equal(reopened.json.view.seat, 1);

    // 重启插件后，规则仍从 storage 恢复。
    await host.setEnabled(UNDERCOVER_PLUGIN_ID, false);
    await host.setEnabled(UNDERCOVER_PLUGIN_ID, true);
    const restored = readUndercoverState(host);
    assert.equal(restored.rules.surfaceMode, "lan_companion");
    assert.equal(restored.phase, "idle");
  } finally {
    lanBroker.close();
    await host.close();
    db.close();
  }
});

test("host exit releases the stage into a resumable pause and resume restores the active phase", async () => {
  const db = new DatabaseSync(":memory:");
  const clock = { value: 1_000 };
  const host = new PluginHost(
    db,
    [undercoverDefinition({ sleep: async () => {}, now: () => clock.value, speakerTickMs: 0 })],
  );
  try {
    await host.startPlugin(UNDERCOVER_PLUGIN_ID);
    await sendUndercoverCommand(host, { type: "open_lobby" });
    await sendUndercoverCommand(host, { type: "start_match" });
    await sendUndercoverCommand(host, { type: "confirm_deal", seat: 1, stageInputId: readUndercoverState(host).stageInputId ?? "" });
    for (let seat = 2; seat <= 6; seat += 1) {
      await sendUndercoverCommand(host, { type: "confirm_deal", seat, stageInputId: readUndercoverState(host).stageInputId ?? "" });
    }
    assert.equal(readUndercoverState(host).phase, "round_intro");
    await sendUndercoverCommand(host, { type: "start_speaking" });
    assert.equal(readUndercoverState(host).phase, "speaking");

    await host.stage.exitPluginStage(UNDERCOVER_PLUGIN_ID);
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(host.stage.activePresentation(), null);
    assert.equal(readUndercoverState(host).hostPaused, true);
    const resume = host.resumableStage();
    assert.ok(resume, "host exit during a match must expose a resumable session");
    assert.equal(resume.title, "谁是卧底");
    assert.match(resume.subtitle ?? "", /第 1 轮 · 发言/);

    const before = readUndercoverState(host).speechRemainingMs;
    clock.value += 10_000;
    assert.equal(readUndercoverState(host).speechRemainingMs, before, "a paused stage must not consume the speaker clock");

    await sendUndercoverCommand(host, { type: "resume_stage" });
    assert.equal(readUndercoverState(host).hostPaused, false);
    assert.equal(host.stage.activePresentation()?.presentation.active, true);
    assert.equal(readUndercoverState(host).phase, "speaking");
  } finally {
    await host.close();
    db.close();
  }
});

test("rule failures keep stage/code/reason on the snapshot and never report a generic timeout", async () => {
  const db = new DatabaseSync(":memory:");
  const host = new PluginHost(db, [undercoverDefinition({ sleep: async () => {}, speakerTickMs: 0 })]);
  try {
    await host.startPlugin(UNDERCOVER_PLUGIN_ID);
    await assert.rejects(
      () => sendUndercoverCommand(host, { type: "start_voting" }),
      (error: unknown) => {
        assert.equal((error as { stage?: unknown }).stage, "undercover_start_voting");
        assert.equal((error as { code?: unknown }).code, "ERR_UNDERCOVER_INVALID_PHASE");
        assert.match((error as Error).message, /当前阶段 idle 不能开始投票/);
        assert.equal(String(error).includes("超时"), false);
        assert.equal(String(error).includes("unknown"), false);
        return true;
      },
    );
    const failure = host.snapshot(UNDERCOVER_PLUGIN_ID).lastError;
    assert.deepEqual(failure, {
      stage: "undercover_start_voting",
      code: "ERR_UNDERCOVER_INVALID_PHASE",
      reason: "当前阶段 idle 不能开始投票",
    });

    await sendUndercoverCommand(host, { type: "open_lobby" });
    await assert.rejects(
      () => sendUndercoverCommand(host, { type: "update_rules", patch: { playerCount: 3 } }),
      (error: unknown) => {
        assert.equal((error as { stage?: unknown }).stage, "validate_rules");
        assert.equal((error as { code?: unknown }).code, "ERR_UNDERCOVER_INVALID_RULES");
        return true;
      },
    );
    assert.equal(readUndercoverState(host).rules.playerCount, DEFAULT_UNDERCOVER_RULES.playerCount, "a rejected patch must not mutate rules");
  } finally {
    await host.close();
    db.close();
  }
});
