import assert from "node:assert/strict";
import { test } from "node:test";
import {
  UNDERCOVER_DYNAMIC_FACE_RECIPES,
  resolveStagePresentation,
} from "../business/plugins/builtin/undercover/choreography.js";
import type {
  PluginSnapshot,
  PluginStagePresentation,
  PluginStageSurfaces,
} from "../shared/plugin-api/index.js";
import { validateDynamicFaceRecipeIssue } from "../shared/plugin-api/index.js";
import type { PluginStage } from "../shared/protocol/index.js";
import {
  assertDeclaredStageSlots,
  missingDeclaredStageSlots,
  type PluginStageAdapter,
} from "../ui/stage/plugin-stage-adapter.js";
import { resolvePluginStageMount } from "../ui/stage/plugin-stage-mount.js";
import {
  computeStageLayout,
  nextCycledDrawerDetent,
  STAGE_BASE_PILL_HEIGHT,
  STAGE_BASE_PILL_WIDTH,
} from "../ui/stage/posture-geometry.js";
import {
  DOCK_HEIGHT,
  FACE_CENTER_X_RATIO,
  HOME_FACE_DOCK_GAP,
  HOME_FACE_TOP_PADDING,
} from "../ui/stage/window-layout.js";
import { EYE, HEAD } from "../ui/face/face-style.js";

const viewport = { width: 844, height: 390 };
const insets = { top: 0, right: 21, bottom: 21, left: 59 };

const presentation: PluginStagePresentation = {
  active: true,
  facePosture: { kind: "full" },
  surfaces: {
    canvas: true,
    capsule: { placement: "top_bar" },
    drawer: null,
    companion: false,
  },
  hostChrome: { hideDefaultDock: true, confirmSystemBackExit: false },
};

const stage: PluginStage = { pluginId: "example-stage", revision: 7, presentation };
const plugin = { id: "example-stage" } as unknown as PluginSnapshot;
const adapter: PluginStageAdapter = {
  pluginId: "example-stage",
  rootTestID: "example-stage",
  useSlots: () => ({ capsule: null, companion: null, canvas: null, drawer: null }),
};

test("stage geometry derives drawer, capsule and companion only from surfaces", () => {
  const posture = { kind: "split_left" as const, widthRatio: 0.38 };
  const emptySurfaces: PluginStageSurfaces = {
    canvas: false,
    capsule: null,
    drawer: null,
    companion: false,
  };
  const declaredSurfaces: PluginStageSurfaces = {
    canvas: true,
    capsule: { placement: "top_bar" },
    drawer: { initialDetent: "peek", allowUserSwipeCollapse: true },
    companion: true,
  };

  const empty = computeStageLayout({
    viewport,
    insets,
    posture,
    drawerDetent: "large",
    surfaces: emptySurfaces,
  });
  const declared = computeStageLayout({
    viewport,
    insets,
    posture,
    drawerDetent: "peek",
    surfaces: declaredSurfaces,
  });

  assert.equal(empty.drawer.visibleHeight, 0);
  assert.equal(empty.topBarCapsuleMaxWidth, null);
  assert.equal(empty.leftCompanion, null);
  assert.ok(declared.drawer.visibleHeight > 0);
  assert.ok((declared.topBarCapsuleMaxWidth ?? 0) > 0);
  assert.notEqual(declared.leftCompanion, null);
});

test("companion home sits above the real dock and keeps the eye target on screen", () => {
  const homeViewport = { width: 874, height: 402 };
  const homeInsets = { top: 0, right: 0, bottom: 20, left: 0 };
  const layout = computeStageLayout({
    viewport: homeViewport,
    insets: homeInsets,
    posture: { kind: "full" },
    drawerDetent: "closed",
    surfaces: { canvas: false, capsule: null, drawer: null, companion: false },
    companionHome: true,
  });
  const baseScale = Math.max(0.01, Math.min(1.08, (homeViewport.width - 32) / 620,
    (homeViewport.height - homeInsets.bottom - 80) / 340));
  const top = HOME_FACE_TOP_PADDING;
  const dockTop = homeViewport.height - homeInsets.bottom - DOCK_HEIGHT;
  const headRadius = HEAD.bodyRadius * baseScale * layout.face.scale;
  const expectedHeadRadius = (dockTop - top - HOME_FACE_DOCK_GAP * 2) / 2;

  assert.ok(Math.abs(layout.face.targetCenterX - FACE_CENTER_X_RATIO * homeViewport.width) < 1e-6);
  assert.ok(Math.abs(layout.face.targetCenterY - (dockTop - HOME_FACE_DOCK_GAP - expectedHeadRadius)) < 1e-6);
  // 874×402 下眼睛约 52pt 宽、80pt 高；由「可用高度」反算缩放，不写死屏幕比例。
  assert.ok(Math.abs(EYE.halfWidth * baseScale * layout.face.scale - 26) < 0.5);
  assert.ok(Math.abs(EYE.halfHeight * baseScale * layout.face.scale - 40) < 0.6);
  assert.ok(Math.abs(layout.face.targetCenterY + headRadius - (dockTop - HOME_FACE_DOCK_GAP)) < 0.6);
  assert.ok(layout.face.targetCenterY - headRadius > top);
  // 圆头把双眼完整包住：眼位收进玻璃面以后，玻璃边缘不该切到眼缘。
  assert.ok(EYE.anchors[0].x - EYE.halfWidth > HEAD.centerX - HEAD.glassRadius);
  assert.ok(EYE.anchors[1].x + EYE.halfWidth < HEAD.centerX + HEAD.glassRadius);
  assert.ok(EYE.anchors[0].y - EYE.halfHeight > HEAD.centerY - HEAD.glassRadius);
  assert.ok(EYE.anchors[1].y + EYE.halfHeight < HEAD.centerY + HEAD.glassRadius);
  assert.ok(HEAD.glassRadius < HEAD.bodyRadius);
  // 插件申请的 full 仍是正中对称，不受主页布局影响。
  const plugin = computeStageLayout({
    viewport: homeViewport,
    insets: homeInsets,
    posture: { kind: "full" },
    drawerDetent: "closed",
    surfaces: { canvas: false, capsule: null, drawer: null, companion: false },
  });
  assert.equal(plugin.face.targetCenterX, homeViewport.width / 2);
  assert.equal(plugin.face.targetCenterY, (homeViewport.height - homeInsets.bottom) / 2);
  assert.equal(plugin.face.scale, 1);
});

test("home head stays above the real dock across landscape sizes", () => {
  for (const [width, height, bottom] of [
    [874, 402, 20],
    [852, 393, 21],
    [812, 375, 21],
    [568, 320, 0],
  ] as const) {
    const layout = computeStageLayout({
      viewport: { width, height },
      insets: { top: 0, right: 0, bottom, left: 0 },
      posture: { kind: "full" },
      drawerDetent: "closed",
      surfaces: { canvas: false, capsule: null, drawer: null, companion: false },
      companionHome: true,
    });
    const baseScale = Math.max(0.01, Math.min(1.08, (width - 32) / 620, (height - bottom - 80) / 340));
    const headRadius = HEAD.bodyRadius * baseScale * layout.face.scale;
    const top = HOME_FACE_TOP_PADDING;
    const dockTop = height - bottom - DOCK_HEIGHT;
    const headBottom = layout.face.targetCenterY + headRadius;
    assert.ok(headBottom <= dockTop, `${width}×${height} head must not cover the dock`);
    assert.ok(headBottom > dockTop - 4, `${width}×${height} head should sit close to the dock`);
    assert.ok(layout.face.targetCenterY - headRadius > top, `${width}×${height} head must clear the top padding`);
  }
});

test("floating, docked and minimized pills contain the round head", () => {
  for (const posture of [
    { kind: "floating_top" as const },
    { kind: "docked_corner" as const, corner: "top_right" as const },
    { kind: "minimized_pill" as const },
  ]) {
    const layout = computeStageLayout({
      viewport: { width: 874, height: 402 },
      insets: { top: 0, right: 21, bottom: 20, left: 0 },
      posture,
      drawerDetent: "closed",
      surfaces: { canvas: false, capsule: null, drawer: null, companion: false },
    });
    const headRadius = HEAD.bodyRadius * layout.face.pillScale;
    const pillHalfW = (STAGE_BASE_PILL_WIDTH * layout.face.pillScale) / 2;
    const pillHalfH = (STAGE_BASE_PILL_HEIGHT * layout.face.pillScale) / 2;
    const centerY = layout.face.targetCenterY;
    assert.ok(layout.face.targetCenterX - headRadius >= layout.face.targetCenterX - pillHalfW);
    assert.ok(layout.face.targetCenterX + headRadius <= layout.face.targetCenterX + pillHalfW);
    assert.ok(centerY - headRadius >= centerY - pillHalfH);
    assert.ok(centerY + headRadius <= centerY + pillHalfH);
  }
});

test("drawer cycling honors whether the declared surface allows collapse", () => {
  assert.equal(nextCycledDrawerDetent("large", true), "peek");
  assert.equal(nextCycledDrawerDetent("large", false), "medium");
});

test("undercover stage declares surfaces and host chrome from phase state", () => {
  const presentation = (
    phase: Parameters<typeof resolveStagePresentation>[0]["phase"],
    surfaceMode: Parameters<typeof resolveStagePresentation>[0]["surfaceMode"] = "on_device",
  ) => resolveStagePresentation({ phase, surfaceMode });

  assert.equal(presentation("idle"), null);

  const lobby = presentation("lobby");
  assert.ok(lobby);
  assert.deepEqual(lobby.surfaces, {
    canvas: true,
    capsule: { placement: "top_bar" },
    drawer: null,
    companion: false,
  });
  assert.deepEqual(lobby.hostChrome, { hideDefaultDock: true, confirmSystemBackExit: false });

  const dealing = presentation("dealing");
  assert.ok(dealing);
  assert.equal(dealing.surfaces.canvas, true);
  assert.equal(dealing.surfaces.companion, false);
  assert.equal(dealing.surfaces.drawer, null);
  assert.equal(dealing.hostChrome.confirmSystemBackExit, true);
  assert.equal(dealing.facePosture.kind, "split_left");
  assert.equal("widthRatio" in dealing.facePosture ? dealing.facePosture.widthRatio : 0, 0.34);
  assert.equal(presentation("dealing", "lan_companion")?.facePosture.kind, "split_left");

  for (const phase of ["round_intro", "speaking"] as const) {
    const stage = presentation(phase);
    assert.ok(stage);
    assert.deepEqual(stage.surfaces, {
      canvas: true,
      capsule: { placement: "top_bar" },
      drawer: null,
      companion: false,
    });
    assert.equal(stage.facePosture.kind, "split_left");
  }

  for (const phase of ["voting", "vote_reveal"] as const) {
    const stage = presentation(phase);
    assert.ok(stage);
    assert.equal(stage.facePosture.kind, "floating_top");
    assert.equal(stage.hostChrome.confirmSystemBackExit, true);
  }

  const gameOver = presentation("game_over");
  assert.ok(gameOver);
  assert.equal(gameOver.surfaces.canvas, true);
  assert.equal(gameOver.hostChrome.confirmSystemBackExit, false);
});

test("undercover face slots are valid v2 recipes without removed fields", () => {
  for (const [slot, spec] of Object.entries(UNDERCOVER_DYNAMIC_FACE_RECIPES)) {
    const issue = validateDynamicFaceRecipeIssue(slot, spec.recipe);
    assert.equal(issue, null, `Face recipe ${slot} must pass host validation: ${issue}`);
  }
});

test("declared stage surfaces reject empty slot content", () => {
  const surfaces: PluginStageSurfaces = {
    canvas: true,
    capsule: { placement: "top_bar" },
    drawer: { initialDetent: "peek", allowUserSwipeCollapse: true },
    companion: true,
  };
  const emptySlots = { capsule: null, companion: null, canvas: null, drawer: null };
  assert.deepEqual(missingDeclaredStageSlots(surfaces, emptySlots), [
    "StageCapsule",
    "StageCompanion",
    "StageCanvas",
    "StageDrawer",
  ]);
  assert.throws(
    () => assertDeclaredStageSlots(surfaces, emptySlots),
    /ERR_PLUGIN_STAGE_SLOT_MISSING: declared surfaces have no content: StageCapsule, StageCompanion, StageCanvas, StageDrawer/,
  );

  assert.deepEqual(missingDeclaredStageSlots(surfaces, {
    capsule: "capsule",
    companion: "companion",
    canvas: "canvas",
    drawer: "drawer",
  }), []);
});

test("plugin stage mount has one ready owner only when snapshot and adapter both exist", () => {
  assert.deepEqual(resolvePluginStageMount(null, [plugin], () => adapter), { status: "none" });

  const ready = resolvePluginStageMount(stage, [plugin], pluginId => pluginId === "example-stage" ? adapter : undefined);
  if (ready.status !== "ready") assert.fail(`expected ready mount, got ${ready.status}`);
  assert.equal(ready.stage, stage);
  assert.equal(ready.plugin, plugin);
  assert.equal(ready.adapter, adapter);
});

test("plugin stage mount reports missing snapshots and adapters as adapter-boundary failures", () => {
  const missingSnapshot = resolvePluginStageMount(stage, [], () => adapter);
  if (missingSnapshot.status !== "failed") assert.fail(`expected failed mount, got ${missingSnapshot.status}`);
  assert.equal(missingSnapshot.stage, stage);
  assert.equal(missingSnapshot.failure.stage, "plugin:example-stage:ui.StageAdapter");
  assert.equal(missingSnapshot.failure.code, "ERR_PLUGIN_STAGE_SNAPSHOT_MISSING");

  const missingAdapter = resolvePluginStageMount(stage, [plugin], () => undefined);
  if (missingAdapter.status !== "failed") assert.fail(`expected failed mount, got ${missingAdapter.status}`);
  assert.equal(missingAdapter.failure.stage, "plugin:example-stage:ui.StageAdapter");
  assert.equal(missingAdapter.failure.code, "ERR_PLUGIN_STAGE_ADAPTER_MISSING");
  assert.match(missingAdapter.failure.reason, /no registered StageAdapter/);
});
