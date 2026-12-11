import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { RobotFaceController, isFaceExpression } from "@lulu/runtime/face";
import { createBuiltinPluginDefinitions } from "../../business/plugins/builtin/index.js";
import type { PluginDefinition } from "../../business/plugins/core/contracts.js";
import { PluginController } from "../../business/plugins/core/controller.js";
import { createEffectScope } from "../../business/plugins/core/effect-scope.js";
import { FaceDriverHub } from "../../business/plugins/core/embodied-drivers.js";
import { PluginHost } from "../../business/plugins/core/host.js";
import { createPluginGateway } from "../../quickjs-host/controllers/plugins.js";
import { extractPluginFailure, PluginKernelError } from "../../shared/plugin-failure.js";
import {
  FACE_EXPRESSION_RECIPES,
  clearDynamicFaceRecipe,
  registerDynamicFaceRecipe,
  resolveFaceExpressionRecipe,
} from "../../ui/face/face-recipes.js";
import { manifestFactory } from "../helpers/factories.js";

const makeManifest = manifestFactory({ category: "vision_motion", icon: "eye", author: { name: "Test" } });

test("Expo stage crash reports exit only the presentation that failed", async () => {
  const database = new DatabaseSync(":memory:");
  const controller = new PluginController(
    createBuiltinPluginDefinitions(),
    {
      database,
      runBackgroundTask: async () => assert.fail("Stage failure started an Agent task"),
      assertUiAction: () => {}, isClosed: () => false,
    },
  );
  const client = createPluginGateway(controller, new RobotFaceController(), () => {}, () => {},
    (stage, error) => assert.fail(`${stage}: ${String(error)}`));
  const pluginId = "undercover";
  const scope = createEffectScope("stage-crash-test", pluginId);
  try {
    const plugin = controller.host.snapshot(pluginId);
    const stage = controller.host.stage.createScopedCapability(plugin.manifest, scope);
    assert.ok(stage);
    const closeOld = stage.usePresentation({
      active: true,
      facePosture: { kind: "full" },
      surfaces: {
        canvas: true,
        capsule: null,
        drawer: { initialDetent: "peek", allowUserSwipeCollapse: true },
        companion: false,
      },
      hostChrome: { hideDefaultDock: true, confirmSystemBackExit: true },
    });
    const old = client.snapshot().stage;
    assert.ok(old);
    closeOld();
    stage.usePresentation({
      active: true,
      facePosture: { kind: "floating_top" },
      surfaces: {
        canvas: true,
        capsule: null,
        drawer: { initialDetent: "large", allowUserSwipeCollapse: false },
        companion: false,
      },
      hostChrome: { hideDefaultDock: true, confirmSystemBackExit: true },
    });
    const current = client.snapshot().stage;
    assert.ok(current);
    assert.notEqual(current.revision, old.revision);

    const error = Object.assign(new Error("cannot draw the picture", { cause: new Error("invalid native path") }),
      { stage: "skia.draw", code: "ERR_PATH" });
    const failure = extractPluginFailure(error, "plugin:undercover:ui.StageDrawer", "ERR_PLUGIN_STAGE_CRASH");
    const action = { event_id: "test-stage-crash", ui_session_id: "test-ui", kind: "tap" as const,
      captured_at: "2026-11-29T00:00:00Z", expires_at: "2026-11-29T00:00:10Z" };
    const reportCrash = (revision: number) =>
      client.control({ id: pluginId, type: "stageCrash", revision, slot: "StageDrawer", failure }, action);

    assert.equal(await reportCrash(old.revision), null);
    assert.deepEqual(client.snapshot().stage, current);
    assert.equal(controller.host.snapshot(pluginId).lastError, undefined);

    assert.deepEqual(await reportCrash(current.revision), {
      stage: "skia.draw", code: "ERR_PATH", reason: "cannot draw the picture (cause: invalid native path)",
    });
    assert.equal(client.snapshot().stage, null);
    assert.deepEqual(controller.host.snapshot(pluginId).lastError, failure);
    assert.deepEqual(controller.host.snapshot(pluginId).state, plugin.state);
  } finally {
    client.close();
    await scope.dispose();
    await controller.close();
    database.close();
  }
});

test("FaceDriverHub & RobotFaceController compose P0-P5 priority layers, orthogonal gaze, and dynamic recipes", async () => {
  const hub = new FaceDriverHub();
  const db = new DatabaseSync(":memory:");

  let bgCtx!: Parameters<PluginDefinition["create"]>[0];
  let fgCtx!: Parameters<PluginDefinition["create"]>[0];

  const bgDef: PluginDefinition = {
    manifest: makeManifest("companion-cat", {
      permissions: ["face.control"],
    }),
    initialState: () => ({}),
    create: (ctx) => {
      bgCtx = ctx;
      return { start: async () => {} };
    },
  };

  const fgDef: PluginDefinition = {
    manifest: makeManifest("tabletop-judge", {
      category: "games_social",
      permissions: ["face.control", "face.register", "stage.ui"],
    }),
    initialState: () => ({}),
    create: (ctx) => {
      fgCtx = ctx;
      return { start: async () => {} };
    },
  };

  const host = new PluginHost(db, [bgDef, fgDef], {
    createFaceCapability: (manifest, scope) => hub.createCapability(manifest, scope),
  });

  await bgCtx.ensureStarted();
  await fgCtx.ensureStarted();

  // Background plugin without `stage.ui` cannot spoof `foreground_stage` lease or register expressions
  assert.throws(
    () => bgCtx.face!.acquireLease("foreground_stage"),
    (err: unknown) => err instanceof PluginKernelError && err.code === "ERR_PLUGIN_PERMISSION_DENIED",
  );
  assert.throws(
    () =>
      bgCtx.face!.registerExpression("hack", {
        eyes: [{ shape: "orb" }, { shape: "orb" }],
        mouth: { kind: "smile" },
      }),
    (err: unknown) => err instanceof PluginKernelError && err.code === "ERR_PLUGIN_PERMISSION_DENIED",
  );

  // Register dynamic expression & acquire background lease BEFORE UI controller attaches (replay test)
  const roundScope = fgCtx.forkScope("tabletop-round");
  const judgeExprId = fgCtx.face!.registerExpression(
    "judge_grin",
    {
      tint: "amber",
      eyes: [
        { shape: "chevron", w: 1.08 },
        { shape: "chevron", w: 1.08 },
      ],
      glyphs: [{ k: "star_sparkle", slot: "ur" }],
    },
    { allowsBlink: false, scope: roundScope },
  );
  assert.equal(judgeExprId, "plugin:tabletop-judge:judge_grin");

  const bgLease = bgCtx.face!.acquireLease("background_ambient");
  bgLease.setExpression("kitty_playful");
  bgLease.setGaze({ x: 0.68, y: -0.22 });

  // Attach UI RobotFaceController and recipe sync bridge
  const controller = new RobotFaceController();
  controller.attachRecipeSyncBridge((id, recipe) => {
    if (recipe) registerDynamicFaceRecipe(id, recipe);
    else clearDynamicFaceRecipe(id);
  });
  hub.attachController(controller);

  // Canonical table remains strictly 63 entries while dynamic lookup resolves the custom recipe
  assert.equal(Object.keys(FACE_EXPRESSION_RECIPES).length, 63);
  assert.equal(isFaceExpression(judgeExprId), true);
  assert.equal(resolveFaceExpressionRecipe(judgeExprId).eyes[0].shape, "chevron");

  // P4 background companion lease drives both expression and gaze when P0-P3 are empty
  assert.equal(controller.getState().expression, "kitty_playful");
  assert.deepEqual(controller.getState().gaze, { x: 0.68, y: -0.22 });

  // P3 conversational voice (`speaking`) overrides P4 expression, while P4 gaze tracking STILL composes!
  controller.setHostPresence({ conversational: "speaking", idle: "neutral" });
  assert.equal(controller.getState().expression, "speaking");
  assert.deepEqual(controller.getState().gaze, { x: 0.68, y: -0.22 });

  // P2 foreground stage plugin overrides P3 conversational expression and gaze
  const fgLease = fgCtx.face!.acquireLease("foreground_stage", roundScope);
  fgLease.setExpression(judgeExprId);
  fgLease.setGaze({ x: -0.4, y: 0.3 });
  assert.equal(controller.getState().expression, judgeExprId);
  assert.deepEqual(controller.getState().gaze, { x: -0.4, y: 0.3 });

  // P1 transient overrides P2 expression, while P2 gaze still composes
  controller.setHostPresence({ transient: "task_verified" });
  assert.equal(controller.getState().expression, "task_verified");
  assert.deepEqual(controller.getState().gaze, { x: -0.4, y: 0.3 });

  // P0 system critical (`sleeping`, closedRest: true) overrides everything and zeroes gaze
  controller.setHostPresence({ systemCritical: "sleeping" });
  assert.equal(controller.getState().expression, "sleeping");
  assert.deepEqual(controller.getState().gaze, { x: 0, y: 0 });

  // Clear P0 & P1 -> back to P2 `judge_grin`
  controller.setHostPresence({ systemCritical: null, transient: null });
  assert.equal(controller.getState().expression, judgeExprId);

  // Disposing forked `roundScope` unwinds P2 lease & dynamic recipe -> falls back to P3 `speaking` + P4 `gaze`!
  await roundScope.dispose();
  assert.equal(isFaceExpression(judgeExprId), false);
  assert.equal(resolveFaceExpressionRecipe(judgeExprId), FACE_EXPRESSION_RECIPES.neutral);
  assert.equal(controller.getState().expression, "speaking");
  assert.deepEqual(controller.getState().gaze, { x: 0.68, y: -0.22 });

  await host.close();
  controller.dispose();
});

