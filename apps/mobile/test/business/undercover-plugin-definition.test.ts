import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  UNDERCOVER_DYNAMIC_FACE_RECIPES,
  resolveStagePresentation,
} from "../../business/plugins/builtin/undercover/choreography.js";
import { undercoverManifest } from "../../business/plugins/builtin/undercover/manifest.js";
import { undercoverDefinition } from "../../business/plugins/builtin/undercover/plugin.js";
import { DEFAULT_UNDERCOVER_RULES } from "../../business/plugins/builtin/undercover/setup.js";
import {
  UNDERCOVER_PLUGIN_ID,
  isUndercoverCampRole,
  type UndercoverCommand,
  type UndercoverPublicState,
} from "../../shared/plugin-public/undercover.js";
import { FaceDriverHub } from "../../business/plugins/core/embodied-drivers.js";
import { PluginHost } from "../../business/plugins/core/host.js";
import { readUndercoverState, sendUndercoverCommand } from "../helpers/undercover.js";

test("plugin definition exposes manifest, persisted rules, stage presentation, stale-input guard and resumable pause", async () => {
  assert.deepEqual(undercoverManifest, {
    id: UNDERCOVER_PLUGIN_ID,
    version: "1.0.0",
    minHostApiVersion: undercoverManifest.minHostApiVersion,
    category: "games_social",
    icon: "gamepad",
    name: { "zh-CN": "谁是卧底主持人", "en-US": "Undercover Host" },
    summary: undercoverManifest.summary,
    author: { name: "Lulu", verified: true },
    permissions: ["face.control", "face.register", "ai.proactive", "stage.ui", "network.lan_room"],
    activation: "on_demand",
  });
  assert.equal(Object.hasOwn(undercoverManifest, "dependencies"), false, "undercover must not depend on the vision service");

  for (const [slot, spec] of Object.entries(UNDERCOVER_DYNAMIC_FACE_RECIPES)) {
    assert.equal(slot.startsWith("host_"), true);
    assert.ok(Object.keys(spec.recipe).length > 0);
  }
  assert.equal(resolveStagePresentation({ phase: "idle", surfaceMode: "on_device" }), null);
  assert.equal(isUndercoverCampRole("undercover"), true);
  assert.equal(isUndercoverCampRole("blank"), true);
  assert.equal(isUndercoverCampRole("civilian"), false);

  const clock = { value: 1_000 };
  const faceHub = new FaceDriverHub();
  const db = new DatabaseSync(":memory:");
  const host = new PluginHost(
    db,
    [undercoverDefinition({ sleep: async () => {}, now: () => clock.value, speakerTickMs: 0, randomInt: () => 0 })],
    { createFaceCapability: (manifest, scope) => faceHub.createCapability(manifest, scope) },
  );
  try {
    await host.startPlugin(UNDERCOVER_PLUGIN_ID);
    assert.equal(readUndercoverState(host).phase, "idle");
    assert.deepEqual(readUndercoverState(host).rules, DEFAULT_UNDERCOVER_RULES);

    await sendUndercoverCommand(host, { type: "update_rules", patch: { playerCount: 6, undercoverCount: 1, blankCount: 0, surfaceMode: "on_device" } });
    assert.equal(readUndercoverState(host).rules.playerCount, 6);

    assert.equal(host.stage.activePresentation(), null);
    await sendUndercoverCommand(host, { type: "open_lobby" });
    assert.equal(readUndercoverState(host).phase, "lobby");
    assert.equal(host.stage.activePluginId(), UNDERCOVER_PLUGIN_ID);
    assert.deepEqual(host.stage.activePresentation()?.presentation, resolveStagePresentation({ phase: "lobby", surfaceMode: "on_device" }));

    await sendUndercoverCommand(host, { type: "open_lobby" });
    assert.equal(readUndercoverState(host).phase, "lobby", "re-opening the lobby must be idempotent");

    // 舞台已挂载时，普通命令必须携带当前 stageInputId，缺失即拒绝。
    await assert.rejects(
      () => host.sendCommand<UndercoverCommand, UndercoverPublicState>(UNDERCOVER_PLUGIN_ID, { type: "start_match" }),
      (error: unknown) => {
        assert.equal((error as { code?: unknown }).code, "ERR_UNDERCOVER_STALE_INPUT");
        assert.equal((error as { stage?: unknown }).stage, "plugin.stage.input");
        return true;
      },
    );

    await sendUndercoverCommand(host, { type: "start_match" });
    assert.equal(readUndercoverState(host).phase, "dealing");
    assert.equal(readUndercoverState(host).lastHostSpeech, "请依次查看自己的词。", "the latest host announcement must reach the stage capsule");
    const dealInput = readUndercoverState(host).stageInputId;
    assert.ok(dealInput);
    assert.deepEqual(host.stage.activePresentation()?.presentation, resolveStagePresentation({ phase: "dealing", surfaceMode: "on_device" }));

    const revealed = await sendUndercoverCommand(host, { type: "set_deal_reveal", seat: 1, unlocked: true, stageInputId: dealInput });
    assert.deepEqual(revealed.dealingReveal, { seat: 1, word: "可乐" });
    assert.equal(readUndercoverState(host).dealingReveal?.seat, 1);

    const confirmed = await sendUndercoverCommand(host, { type: "confirm_deal", seat: 1, stageInputId: dealInput });
    assert.equal(confirmed.dealingSeat, 2);
    const staleInput = readUndercoverState(host).stageInputId;
    assert.notEqual(staleInput, dealInput);
    await assert.rejects(
      () => sendUndercoverCommand(host, { type: "set_deal_reveal", seat: 2, unlocked: true, stageInputId: dealInput }),
      (error: unknown) => {
        assert.equal((error as { code?: unknown }).code, "ERR_UNDERCOVER_STALE_INPUT");
        assert.equal((error as { stage?: unknown }).stage, "plugin.stage.input");
        assert.match(String((error as Error).message), /对局状态已推进/);
        return true;
      },
    );

    await sendUndercoverCommand(host, { type: "set_paused", paused: true });
    assert.equal(readUndercoverState(host).hostPaused, true);
    assert.equal(host.stage.activePresentation(), null, "pausing must release the stage presentation");
    const resumable = host.resumableStage();
    assert.ok(resumable);
    assert.equal(resumable.title, "谁是卧底");
    assert.match(resumable.subtitle ?? "", /发词/);

    await sendUndercoverCommand(host, { type: "resume_stage" });
    assert.equal(readUndercoverState(host).hostPaused, false);
    assert.equal(host.resumableStage(), null);
    assert.equal(host.stage.activePresentation()?.presentation.active, true);

    await sendUndercoverCommand(host, { type: "exit_to_idle" });
    assert.equal(readUndercoverState(host).phase, "idle");
    assert.equal(host.stage.activePresentation(), null);
    assert.equal(host.snapshot(UNDERCOVER_PLUGIN_ID).lastError, undefined);
  } finally {
    await host.close();
    db.close();
  }
});
