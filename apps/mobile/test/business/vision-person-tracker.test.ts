import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { RobotFaceController } from "@lulu/runtime/face";
import {
  PERSON_TRACKER_SERVICE_ID,
  encodeJpegDataUri,
  visionPersonTrackerDefinition,
  type DetectedCameraFace,
  type PersonTrackerService,
  type PersonTrackingFrame,
} from "../../business/plugins/builtin/vision-person-tracker/plugin.js";
import { VisionBroker, type NativeDeviceCameraFrame, type NativeDeviceCameraPort } from "../../business/capabilities/device-camera.js";
import type { PluginDefinition } from "../../business/plugins/core/contracts.js";
import { createEffectScope } from "../../business/plugins/core/effect-scope.js";
import { FaceDriverHub, createVisionCapability } from "../../business/plugins/core/embodied-drivers.js";
import { PluginHost } from "../../business/plugins/core/host.js";

class FakeTrackingCameraPort implements NativeDeviceCameraPort {
  permissionState: "granted" | "denied" | "undetermined" | "unavailable" = "granted";
  foreground = true;
  facesQueue: DetectedCameraFace[][] = [];
  defaultFaces: DetectedCameraFace[] = [
    {
      trackId: 7,
      offsetX: 0.4,
      offsetY: -0.1,
      width: 0.28,
      height: 0.36,
      confidence: 0.96,
    },
  ];

  readonly openCalls: Array<{
    facing: string;
    maxDimension: number;
    maxFps: number;
    sessionId: string;
  }> = [];
  readonly closeCalls: string[] = [];
  readonly activeSessions = new Map<
    string,
    { facing: string; maxDimension: number; maxFps: number; seq: number }
  >();

  permission(): string {
    return this.permissionState;
  }

  async requestPermission(): Promise<string> {
    this.permissionState = "granted";
    return "granted";
  }

  async openSession(
    facing: string,
    maxDimension: number,
    maxFps: number,
    sessionId: string,
  ): Promise<string> {
    const resolvedId = sessionId.trim() || `cam-${this.openCalls.length + 1}`;
    this.openCalls.push({ facing, maxDimension, maxFps, sessionId: resolvedId });
    this.activeSessions.set(resolvedId, { facing, maxDimension, maxFps, seq: 0 });
    return resolvedId;
  }

  reconfigureSession(sessionId: string, maxDimension: number, maxFps: number): void {
    const session = this.activeSessions.get(sessionId);
    if (!session) {
      throw new Error(
        `[stage=native.reconfigure code=ERR_DEVICE_CAMERA_SESSION_MISSING] ${sessionId}`,
      );
    }
    session.maxDimension = maxDimension;
    session.maxFps = maxFps;
  }

  status(sessionId: string): string {
    const session = this.activeSessions.get(sessionId);
    if (!session) {
      throw new Error(
        `[stage=native.status code=ERR_DEVICE_CAMERA_SESSION_MISSING] ${sessionId}`,
      );
    }
    return JSON.stringify({
      sessionId,
      facing: session.facing,
      frames: session.seq,
      width: session.maxDimension,
      height: Math.round((session.maxDimension * 9) / 16),
      closed: false,
    });
  }

  async captureFrame(
    sessionId: string,
    maxDimension: number,
    afterSeq: number,
  ): Promise<NativeDeviceCameraFrame> {
    const session = this.activeSessions.get(sessionId);
    if (!session) {
      throw new Error(
        `[stage=native.capture code=ERR_DEVICE_CAMERA_SESSION_MISSING] ${sessionId}`,
      );
    }
    if (afterSeq > 0) {
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    if (!this.activeSessions.has(sessionId)) {
      throw new Error(`[stage=native.capture code=ERR_DEVICE_CAMERA_CLOSED] ${sessionId}`);
    }
    session.seq = Math.max(session.seq + 1, afterSeq + 1);
    const faces =
      this.facesQueue.length > 0 ? this.facesQueue.shift()! : this.defaultFaces;
    const width = Math.min(maxDimension, session.maxDimension);
    const height = Math.round((width * 9) / 16);
    const jpeg = new Uint8Array([
      0xff,
      0xd8,
      0xff,
      0xe0,
      session.seq & 0xff,
      0xff,
      0xd9,
    ]);
    return {
      jpeg,
      width,
      height,
      facing: session.facing,
      capturedAtMs: Date.now(),
      seq: session.seq,
      faces,
    };
  }

  closeSession(sessionId: string): void {
    if (this.activeSessions.delete(sessionId)) {
      this.closeCalls.push(sessionId);
    }
  }

  setForeground(active: boolean): void {
    this.foreground = active;
  }

  stopAll(): void {
    for (const id of [...this.activeSessions.keys()]) {
      this.closeSession(id);
    }
  }
}

test("vision-person-tracker strictly enforces 0-subscriber camera OFF, ref-counted sharing, EMA smoothing, and base64 JPEG portrait", async () => {
  const rawBytes = new Uint8Array([0xff, 0xd8, 0x01, 0x02, 0x03, 0xff, 0xd9]);
  const uri = encodeJpegDataUri(rawBytes);
  assert.equal(uri.startsWith("data:image/jpeg;base64,"), true);
  assert.deepEqual(
    Uint8Array.from(Buffer.from(uri.slice("data:image/jpeg;base64,".length), "base64")),
    rawBytes,
  );

  const cameraPort = new FakeTrackingCameraPort();
  cameraPort.facesQueue.push(
    [{ trackId: 11, offsetX: 0.6, offsetY: 0.2, width: 0.3, height: 0.35, confidence: 0.95 }],
    [{ trackId: 11, offsetX: 0.2, offsetY: 0.0, width: 0.3, height: 0.35, confidence: 0.95 }],
  );

  const visionBroker = new VisionBroker();
  visionBroker.attachNativePort(cameraPort);

  let resolvedService: PersonTrackerService | undefined;
  const consumerProbeDef: PluginDefinition = {
    manifest: {
      id: "tracker-consumer-probe",
      version: "1.0.0",
      minHostApiVersion: 3,
      category: "utilities",
      icon: "eye",
      name: { "zh-CN": "Probe", "en-US": "Probe" },
      summary: { "zh-CN": "Probe", "en-US": "Probe" },
      author: { name: "Test" },
      permissions: [],
      dependencies: [{ service: PERSON_TRACKER_SERVICE_ID, versionRange: "^1.0.0", optional: false }],
    },
    initialState: () => ({}),
    create: (ctx) => ({
      start: async () => {
        resolvedService = ctx.services.get<PersonTrackerService>(PERSON_TRACKER_SERVICE_ID);
      },
    }),
  };

  const db = new DatabaseSync(":memory:");
  const host = new PluginHost(db, [visionPersonTrackerDefinition(), consumerProbeDef], {
    createVisionCapability: (manifest, scope) =>
      createVisionCapability(manifest, scope, visionBroker),
  });
  await host.startAll();

  // Idle invariant: enabled plugin with 0 tracking consumers MUST NOT open camera!
  assert.equal(cameraPort.openCalls.length, 0);
  assert.equal(cameraPort.activeSessions.size, 0);
  assert.equal((host.snapshot("vision-person-tracker").state as any).streaming, false);
  assert.ok(resolvedService, "Expected vision.person-tracker service to resolve via PluginHost DAG");

  const consumerScopeA = createEffectScope("consumer-a");
  const consumerScopeB = createEffectScope("consumer-b");
  const framesA: PersonTrackingFrame[] = [];
  const framesB: PersonTrackingFrame[] = [];

  const subA = await resolvedService!.acquireTracking(
    { maxFps: 8, smoothingAlpha: 0.5 },
    (frame) => framesA.push(frame),
    consumerScopeA,
  );
  await resolvedService!.acquireTracking(
    { maxFps: 10, smoothingAlpha: 0.5 },
    (frame) => framesB.push(frame),
    consumerScopeB,
  );

  assert.equal(subA.previewSessionId.length > 0, true);
  assert.equal(
    cameraPort.openCalls.length,
    1,
    "Two concurrent consumers must share a single native front-camera stream",
  );
  assert.equal(resolvedService!.isStreaming(), true);

  const deadline = Date.now() + 500;
  while (framesA.length < 2 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(framesA.length >= 2, true);
  assert.equal(framesB.length >= 1, true);
  assert.equal(framesA[0]!.primaryTarget?.offsetX, 0.6);
  // Second frame raw offsetX=0.2 with alpha=0.5 -> smoothed 0.4!
  assert.equal(framesA[1]!.primaryTarget?.offsetX, 0.4);

  const portrait = await resolvedService!.capturePortrait({ maxDimension: 320 });
  assert.equal(portrait.dataUri.startsWith("data:image/jpeg;base64,"), true);

  // Dispose consumer A -> stream stays open for consumer B
  await consumerScopeA.dispose();
  assert.equal(resolvedService!.isStreaming(), true);
  assert.equal(cameraPort.activeSessions.size, 1);

  // Dispose consumer B -> camera closes IMMEDIATELY!
  await consumerScopeB.dispose();
  assert.equal(resolvedService!.isStreaming(), false);
  assert.equal(cameraPort.activeSessions.size, 0);

  await host.close();
  visionBroker.close();
});

test("vision-person-tracker companion tracks faces with screen gaze, captures portraits, yields cleanly, and persists state", async () => {
  const cameraPort = new FakeTrackingCameraPort();
  cameraPort.facesQueue.push(
    [{ trackId: 21, offsetX: -0.5, offsetY: -0.2, width: 0.28, height: 0.36, confidence: 0.96 }],
    [{ trackId: 21, offsetX: -0.5, offsetY: -0.2, width: 0.28, height: 0.36, confidence: 0.96 }],
    [{ trackId: 21, offsetX: 0.04, offsetY: 0.0, width: 0.28, height: 0.36, confidence: 0.96 }],
    [{ trackId: 21, offsetX: 0.48, offsetY: 0.2, width: 0.28, height: 0.36, confidence: 0.96 }],
  );

  const visionBroker = new VisionBroker();
  visionBroker.attachNativePort(cameraPort);

  const hub = new FaceDriverHub();
  const faceController = new RobotFaceController();
  hub.attachController(faceController);

  let resolvedService: PersonTrackerService | undefined;
  const consumerProbeDef: PluginDefinition = {
    manifest: {
      id: "tracker-consumer-yield-probe",
      version: "1.0.0",
      minHostApiVersion: 3,
      category: "utilities",
      icon: "eye",
      name: { "zh-CN": "Probe", "en-US": "Probe" },
      summary: { "zh-CN": "Probe", "en-US": "Probe" },
      author: { name: "Test" },
      permissions: [],
      dependencies: [{ service: PERSON_TRACKER_SERVICE_ID, versionRange: "^1.0.0", optional: false }],
    },
    initialState: () => ({}),
    create: (ctx) => ({
      start: async () => {
        resolvedService = ctx.services.get<PersonTrackerService>(PERSON_TRACKER_SERVICE_ID);
      },
    }),
  };

  const db = new DatabaseSync(":memory:");
  const buildHost = () =>
    new PluginHost(db, [visionPersonTrackerDefinition({ defaultSmoothingAlpha: 1 }), consumerProbeDef], {
      createVisionCapability: (manifest, scope) =>
        createVisionCapability(manifest, scope, visionBroker),
      createFaceCapability: (manifest, scope) =>
        hub.createCapability(manifest, scope),
    });

  const host = buildHost();
  try {
    await host.startAll();

    const idleState = host.snapshot("vision-person-tracker").state as any;
    assert.equal(idleState.streaming, false);
    assert.equal(idleState.companionFollowEnabled, false);
    assert.equal(idleState.trackingStatus, "idle");

    await host.sendCommand("vision-person-tracker", {
      type: "set_companion_follow",
      enabled: true,
    });

    const deadline = Date.now() + 1200;
    while (
      Date.now() < deadline &&
      ((host.snapshot("vision-person-tracker").state as any).trackingStatus === "idle" ||
        (host.snapshot("vision-person-tracker").state as any).faceCount === 0 ||
        faceController.getState().gaze.x <= 0.2)
    ) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }

    const activeState = host.snapshot("vision-person-tracker").state as any;
    assert.equal(activeState.streaming, true);
    assert.equal(activeState.companionFollowEnabled, true);
    assert.equal(activeState.faceCount, 1);
    assert.ok(activeState.primaryTarget);
    assert.match(activeState.trackingStatus, /searching|centered/);
    assert.equal(faceController.getState().gaze.x > 0.2, true);
    assert.equal(faceController.getState().gaze.y < 0, true);

    const portraitResult = (await host.sendCommand("vision-person-tracker", {
      type: "capture_portrait",
    })) as { dataUri: string };
    assert.equal(portraitResult.dataUri.startsWith("data:image/jpeg;base64,"), true);
    assert.equal(
      (host.snapshot("vision-person-tracker").state as any).lastPortrait?.dataUri,
      portraitResult.dataUri,
    );

    // Yield to upper consumer plugin cleanly
    const consumerScope = createEffectScope("upper-consumer");
    const sub = await resolvedService!.acquireTracking(
      { maxFps: 8 },
      () => {},
      consumerScope,
    );
    const yieldedState = host.snapshot("vision-person-tracker").state as any;
    assert.equal(yieldedState.trackingStatus, "yielded_to_consumer");
    assert.deepEqual(faceController.getState().gaze, { x: 0, y: 0 });

    await sub.release();
    await consumerScope.dispose();
    const resumeDeadline = Date.now() + 800;
    while (
      Date.now() < resumeDeadline &&
      (host.snapshot("vision-person-tracker").state as any).trackingStatus === "yielded_to_consumer"
    ) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const resumedState = host.snapshot("vision-person-tracker").state as any;
    assert.equal(resumedState.streaming, true);
    assert.notEqual(resumedState.trackingStatus, "yielded_to_consumer");

    // Turning companion follow OFF drops stream to 0 and returns to idle
    await host.sendCommand("vision-person-tracker", {
      type: "set_companion_follow",
      enabled: false,
    });
    const offState = host.snapshot("vision-person-tracker").state as any;
    assert.equal(offState.streaming, false);
    assert.equal(offState.trackingStatus, "idle");
    assert.equal(cameraPort.activeSessions.size, 0);

    // Re-enable before closing and verify persistence across PluginHost restart
    await host.sendCommand("vision-person-tracker", {
      type: "set_companion_follow",
      enabled: true,
    });
  } finally {
    await host.close();
  }

  const host2 = buildHost();
  try {
    await host2.startAll();
    const waitStart = Date.now() + 500;
    while (
      Date.now() < waitStart &&
      !(host2.snapshot("vision-person-tracker").state as any).streaming
    ) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const rebootState = host2.snapshot("vision-person-tracker").state as any;
    assert.equal(rebootState.companionFollowEnabled, true);
    assert.equal(rebootState.streaming, true);
  } finally {
    await host2.close();
    faceController.dispose();
    visionBroker.close();
  }
});

test("vision-person-tracker surfaces camera permission denial, recovers after access is granted, and restores the failure on restart", async () => {
  const cameraPort = new FakeTrackingCameraPort();
  cameraPort.defaultFaces = [
    { trackId: 33, offsetX: -0.45, offsetY: 0.25, width: 0.28, height: 0.36, confidence: 0.95 },
  ];
  const visionBroker = new VisionBroker();
  visionBroker.attachNativePort(cameraPort);

  cameraPort.permissionState = "denied";
  const db = new DatabaseSync(":memory:");
  const buildHost = () =>
    new PluginHost(db, [visionPersonTrackerDefinition({ defaultSmoothingAlpha: 1, defaultMaxFps: 10 })], {
      createVisionCapability: (manifest, scope) =>
        createVisionCapability(manifest, scope, visionBroker),
    });

  const host = buildHost();
  try {
    await host.startAll();
    await assert.rejects(
      () =>
        host.sendCommand("vision-person-tracker", {
          type: "set_companion_follow",
          enabled: true,
        }),
      (error: any) => error?.code === "ERR_CAMERA_PERMISSION_DENIED",
    );
    const deniedSnap = host.snapshot("vision-person-tracker");
    assert.equal(
      ((deniedSnap.state as any).lastError as string | null)?.includes("ERR_CAMERA_PERMISSION_DENIED"),
      true,
    );
    assert.equal(String(deniedSnap.lastError?.code), "ERR_CAMERA_PERMISSION_DENIED");

    cameraPort.permissionState = "granted";
    await host.sendCommand("vision-person-tracker", {
      type: "set_companion_follow",
      enabled: true,
    });
    assert.equal((host.snapshot("vision-person-tracker").state as any).streaming, true);
    assert.equal((host.snapshot("vision-person-tracker").state as any).lastError, null);
    assert.equal(host.snapshot("vision-person-tracker").lastError, undefined);
  } finally {
    await host.close();
  }

  // Reboot with persisted companionFollowEnabled=true while camera permission is denied -> startup error must surface
  cameraPort.permissionState = "denied";
  const host2 = buildHost();
  try {
    await host2.startAll();
    const failDeadline = Date.now() + 600;
    while (
      Date.now() < failDeadline &&
      !(host2.snapshot("vision-person-tracker").state as any).lastError
    ) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const bootErrSnap = host2.snapshot("vision-person-tracker");
    assert.equal(
      ((bootErrSnap.state as any).lastError as string | null)?.includes("ERR_CAMERA_PERMISSION_DENIED"),
      true,
    );
    assert.equal(String(bootErrSnap.lastError?.code), "ERR_CAMERA_PERMISSION_DENIED");
  } finally {
    await host2.close();
    visionBroker.close();
  }
});
