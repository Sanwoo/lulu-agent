import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { RobotFaceController } from "@lulu/runtime/face";
import { VisionBroker } from "../../business/capabilities/device-camera.js";
import type {
  DeviceCameraFrame,
  PluginDefinition,
} from "../../business/plugins/core/contracts.js";
import {
  FaceDriverHub,
  createVisionCapability,
} from "../../business/plugins/core/embodied-drivers.js";
import { PluginHost } from "../../business/plugins/core/host.js";
import { wait } from "../helpers/async.js";
import { FakeNativeDeviceCamera } from "../helpers/native-ports.js";

interface PersonSeatTrack {
  readonly seat: number;
  readonly gazeX: number;
  readonly gazeY: number;
}

interface PersonTrackerService {
  seats(): readonly PersonSeatTrack[];
  latestFrame(): DeviceCameraFrame | undefined;
  previewSessionId(): string | undefined;
}

test("Cross-plugin DAG ecosystem (vision-person-tracker -> games-tabletop-referee) coordinates camera, face, stage, and AI bus with clean cascading unwind", async (t) => {
  const db = new DatabaseSync(":memory:");

  const faceController = new RobotFaceController();
  const faceHub = new FaceDriverHub();
  faceHub.attachController(faceController);

  const nativeCamera = new FakeNativeDeviceCamera();
  const visionBroker = new VisionBroker();
  visionBroker.attachNativePort(nativeCamera);
  t.after(() => {
    visionBroker.close();
    faceController.dispose();
    try { db.close(); } catch {}
  });

  const spokenAnnouncements: string[] = [];

  const personTrackerPlugin: PluginDefinition<{ framesSeen: number }> = {
    manifest: {
      id: "vision-person-tracker",
      version: "1.1.0",
      minHostApiVersion: 3,
      category: "vision_motion",
      icon: "eye",
      name: { "zh-CN": "视觉座位追踪", "en-US": "Person Seat Tracker" },
      summary: { "zh-CN": "实时识别玩家方位与座位分布", "en-US": "Real-time player seat tracking" },
      author: { name: "LULU Vision Lab", verified: true },
      permissions: ["camera.front"],
      provides: [{ id: "vision.person-tracker", version: "1.1.0" }],
    },
    initialState: () => ({ framesSeen: 0 }),
    create(ctx) {
      let latest: DeviceCameraFrame | undefined;
      let previewId: string | undefined;
      const detectedSeats: PersonSeatTrack[] = [
        { seat: 1, gazeX: -0.65, gazeY: -0.05 },
        { seat: 3, gazeX: 0.58, gazeY: -0.08 },
      ];

      return {
        async start() {
          const stream = await ctx.vision!.subscribeFrames(
            { facing: "front", maxDimension: 640, maxFps: 8 },
            (frame) => {
              latest = frame;
              ctx.setState((prev) => ({ framesSeen: prev.framesSeen + 1 }));
            },
          );
          previewId = stream.previewSessionId;
          ctx.services.provide<PersonTrackerService>("vision.person-tracker", {
            seats: () => detectedSeats,
            latestFrame: () => latest,
            previewSessionId: () => previewId,
          });
        },
      };
    },
  };

  const tabletopRefereePlugin: PluginDefinition<{ phase: string; targetSeat: number | null }> = {
    manifest: {
      id: "games-tabletop-referee",
      version: "2.0.0",
      minHostApiVersion: 3,
      category: "games_social",
      icon: "sparkles",
      name: { "zh-CN": "桌游 AI 法官", "en-US": "Tabletop AI Referee" },
      summary: { "zh-CN": "回合行动与静默交互裁判", "en-US": "Turn-based tabletop AI referee" },
      author: { name: "LULU Games", verified: true },
      permissions: [
        "stage.ui",
        "face.register",
        "face.control",
        "ai.context",
        "ai.intercept",
        "ai.proactive",
      ],
      dependencies: [
        { service: "vision.person-tracker", versionRange: "^1.0.0", optional: false },
      ],
    },
    initialState: () => ({ phase: "idle", targetSeat: null }),
    create(ctx) {
      return {
        async start() {
          ctx.services.whenAvailable<PersonTrackerService>(
            "vision.person-tracker",
            async (tracker, depScope) => {
              const judgeFaceId = ctx.face!.registerExpression(
                "tabletop_judge",
                {
                  tint: "amber",
                  ambient: 0.45,
                  eyes: [
                    { shape: "chevron", w: 1.08 },
                    { shape: "chevron", w: 1.08 },
                  ],
                  glyphs: [{ k: "star_sparkle", slot: "ur" }],
                },
                { allowsBlink: false, scope: depScope },
              );

              const target = tracker.seats().find((s) => s.seat === 3)!;
              const faceLease = ctx.face!.acquireLease("foreground_stage", depScope);
              faceLease.setExpression(judgeFaceId);
              faceLease.setGaze({ x: target.gazeX, y: target.gazeY });

              ctx.stage!.usePresentation(
                {
                  active: true,
                  facePosture: { kind: "floating_top", scale: 0.34, chrome: "pill" },
                  surfaces: {
                    canvas: true,
                    capsule: null,
                    drawer: { initialDetent: "peek", allowUserSwipeCollapse: true },
                    companion: false,
                  },
                  hostChrome: { hideDefaultDock: true, confirmSystemBackExit: true },
                },
                depScope,
              );

              ctx.ai!.usePersonaOverlay(
                {
                  mode: "stage_persona",
                  instructions: "你是桌游裁判，行动阶段严禁泄露玩家手牌。",
                },
                depScope,
              );

              ctx.ai!.useTurnAssembler(async (draft, _signal, next) => {
                const frame = tracker.latestFrame();
                const seatSummary = tracker
                  .seats()
                  .map((s) => `Seat#${s.seat}(gaze=${s.gazeX})`)
                  .join(", ");
                return next({
                  ...draft,
                  contextBlocks: [
                    ...draft.contextBlocks,
                    {
                      pluginId: ctx.manifest.id,
                      priority: 90,
                      text: `Visible seats: ${seatSummary}`,
                    },
                  ],
                  ephemeralImages: frame
                    ? [
                        ...draft.ephemeralImages,
                        {
                          pluginId: ctx.manifest.id,
                          mimeType: "image/jpeg",
                          bytes: frame.jpeg,
                        },
                      ]
                    : draft.ephemeralImages,
                });
              }, depScope);

              ctx.ai!.interceptToolCall((call) => {
                if (call.toolName === "reveal_secret_role") {
                  return {
                    decision: "deny",
                    stage: "tabletop.action_guard",
                    code: "ERR_ACTION_SILENCE_RULE",
                    reason: "Action phase forbids revealing hidden hands aloud",
                  };
                }
                return undefined;
              }, depScope);

              ctx.setState({ phase: "action_phase", targetSeat: target.seat });
              await ctx.ai!.speak({
                spokenText: "请保持安静，当前玩家请在屏幕点选行动目标。",
                delivery: "interrupt",
              });
            },
          );
        },
      };
    },
  };

  const host = new PluginHost(db, [tabletopRefereePlugin, personTrackerPlugin], {
    createFaceCapability: (manifest, scope) => faceHub.createCapability(manifest, scope),
    createVisionCapability: (manifest, scope) =>
      createVisionCapability(manifest, scope, visionBroker),
    aiBridge: {
      speak: async ({ spokenText }) => {
        spokenAnnouncements.push(spokenText);
        return { completed: true };
      },
    },
  });

  // Topological boot order starts provider (`vision-person-tracker`) before consumer (`games-tabletop-referee`)
  await host.startAll();
  await wait(100);

  assert.equal(host.snapshot("vision-person-tracker").lifecycle, "active");
  assert.equal(host.snapshot("games-tabletop-referee").lifecycle, "active");
  assert.equal(host.snapshot("games-tabletop-referee").lastError, undefined);
  assert.deepEqual(host.snapshot("games-tabletop-referee").state, {
    phase: "action_phase",
    targetSeat: 3,
  });

  // 1. Face + Gaze active at P2 foreground stage priority
  assert.equal(faceController.getState().expression, "plugin:games-tabletop-referee:tabletop_judge");
  assert.deepEqual(faceController.getState().gaze, { x: 0.58, y: -0.08 });

  // 2. Morphable First-Screen Stage active
  assert.deepEqual(host.stage.activePresentation()?.presentation, {
    active: true,
    facePosture: { kind: "floating_top", scale: 0.34, chrome: "pill" },
    surfaces: {
      canvas: true,
      capsule: null,
      drawer: { initialDetent: "peek", allowUserSwipeCollapse: true },
      companion: false,
    },
    hostChrome: { hideDefaultDock: true, confirmSystemBackExit: true },
  });

  // 3. Dual-Loop AI Bus injects live camera JPEG + enforces action tool guard + delivered speech
  assert.equal(spokenAnnouncements.length, 1);
  const assembled = await host.ai.assembleTurn({
    channel: "task",
    userText: "现在场上有哪些座位？",
  });
  assert.ok(assembled.contextBlocks.some((block) => block.text.includes("Seat#3")));
  assert.equal(assembled.ephemeralImages.length, 1);
  assert.equal(assembled.ephemeralImages[0]?.mimeType, "image/jpeg");
  assert.equal(assembled.ephemeralImages[0]?.bytes[0], 0xff);

  const guardVerdict = await host.ai.evaluateToolCall({
    channel: "voice",
    toolName: "reveal_secret_role",
    approvalMode: "ask",
    arguments: { seat: 3 },
  });
  assert.equal(guardVerdict?.decision, "deny");
  assert.equal(guardVerdict?.code, "ERR_ACTION_SILENCE_RULE");

  // 4. Cascading Unwind: disabling `vision-person-tracker` suspends `games-tabletop-referee` -> `waiting_dependency`
  //    and deterministically unwinds face recipe/lease, morphable stage, AI hooks, and native camera!
  await host.setEnabled("vision-person-tracker", false);
  assert.equal(host.snapshot("vision-person-tracker").lifecycle, "stopped");
  assert.equal(host.snapshot("games-tabletop-referee").lifecycle, "waiting_dependency");
  assert.equal(faceController.getState().expression, "neutral");
  assert.deepEqual(faceController.getState().gaze, { x: 0, y: 0 });
  assert.equal(host.stage.activePresentation(), null);
  assert.equal(nativeCamera.activeSessions.size, 0);

  // 5. Auto-Wake Recovery: re-enabling `vision-person-tracker` automatically resumes `games-tabletop-referee`!
  await host.setEnabled("vision-person-tracker", true);
  await wait(100);
  assert.equal(host.snapshot("vision-person-tracker").lifecycle, "active");
  assert.equal(host.snapshot("games-tabletop-referee").lifecycle, "active");
  assert.equal(faceController.getState().expression, "plugin:games-tabletop-referee:tabletop_judge");
  assert.equal(host.stage.activePresentation()?.pluginId, "games-tabletop-referee");
  assert.equal(nativeCamera.activeSessions.size, 1);

  await host.close();
  visionBroker.close();
  faceController.dispose();
  db.close();
});
