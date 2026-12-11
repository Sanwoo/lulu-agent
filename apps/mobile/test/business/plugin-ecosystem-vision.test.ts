import assert from "node:assert/strict";
import test from "node:test";
import { VisionBroker } from "../../business/capabilities/device-camera.js";
import type {
  DeviceCameraFrame,
  PluginManifest,
} from "../../business/plugins/core/contracts.js";
import { createEffectScope } from "../../business/plugins/core/effect-scope.js";
import { createVisionCapability } from "../../business/plugins/core/embodied-drivers.js";
import { PluginKernelError } from "../../shared/plugin-failure.js";
import { wait } from "../helpers/async.js";
import { FakeNativeDeviceCamera } from "../helpers/native-ports.js";

test("VisionBroker multiplexes per-facing camera sessions, dynamically reconfigures bounds, and enforces single-frame backpressure", async () => {
  const nativePort = new FakeNativeDeviceCamera();
  const broker = new VisionBroker();
  broker.attachNativePort(nativePort);

  const fastFrames: DeviceCameraFrame[] = [];
  const slowFrames: DeviceCameraFrame[] = [];
  const backFrames: DeviceCameraFrame[] = [];
  let activeSlowCallbacks = 0;
  let maxConcurrentSlowCallbacks = 0;

  // Subscriber 1 on front camera: 320px @ 4 FPS, intentionally slow (150ms processing)
  const subSlow = await broker.subscribeFrames(
    { facing: "front", maxDimension: 320, maxFps: 4 },
    async (frame) => {
      activeSlowCallbacks += 1;
      if (activeSlowCallbacks > maxConcurrentSlowCallbacks) {
        maxConcurrentSlowCallbacks = activeSlowCallbacks;
      }
      // Mutate buffer locally to prove defensive isolation across subscribers
      frame.jpeg[0] = 0x00;
      slowFrames.push(frame);
      await wait(150);
      activeSlowCallbacks -= 1;
    },
  );

  assert.equal(nativePort.openCalls.length, 1);
  assert.equal(nativePort.openCalls[0]?.facing, "front");
  assert.equal(nativePort.openCalls[0]?.maxDimension, 320);
  assert.equal(nativePort.openCalls[0]?.maxFps, 4);

  // Subscriber 2 on front camera: 1280px @ 15 FPS -> shares the SAME native session & upgrades ceiling
  const subFast = await broker.subscribeFrames(
    { facing: "front", maxDimension: 1280, maxFps: 15 },
    (frame) => {
      fastFrames.push(frame);
    },
  );

  assert.equal(subFast.previewSessionId, subSlow.previewSessionId);
  assert.equal(nativePort.openCalls.filter((c) => c.facing === "front").length, 1);
  assert.deepEqual(nativePort.reconfigureCalls.at(-1), {
    sessionId: subFast.previewSessionId,
    maxDimension: 1280,
    maxFps: 15,
  });

  // Subscriber 3 on back camera: opens an independent native session
  const subBack = await broker.subscribeFrames(
    { facing: "back", maxDimension: 640, maxFps: 6 },
    (frame) => {
      backFrames.push(frame);
    },
  );
  assert.notEqual(subBack.previewSessionId, subFast.previewSessionId);
  assert.equal(nativePort.activeSessions.size, 2);

  await wait(340);

  // Fast front subscriber receives high-rate 1280px frames with intact JFIF header,
  // while slow front subscriber receives downscaled 320px frames with strict single-frame-in-flight backpressure.
  assert.ok(fastFrames.length >= 3, `expected >= 3 fast frames, got ${fastFrames.length}`);
  assert.ok(slowFrames.length >= 1, `expected >= 1 slow frame, got ${slowFrames.length}`);
  assert.ok(fastFrames.length > slowFrames.length);
  assert.equal(maxConcurrentSlowCallbacks, 1);
  assert.equal(fastFrames[0]?.width, 1280);
  assert.equal(fastFrames[0]?.jpeg[0], 0xff);
  assert.equal(slowFrames[0]?.width, 320);
  assert.ok(backFrames.length >= 1);
  assert.equal(backFrames[0]?.facing, "back");

  // Closing the high-spec front subscriber downgrades the shared front session back to (320, 4)
  subFast.close();
  assert.equal(nativePort.activeSessions.has(subSlow.previewSessionId), true);
  assert.deepEqual(nativePort.reconfigureCalls.at(-1), {
    sessionId: subSlow.previewSessionId,
    maxDimension: 320,
    maxFps: 4,
  });

  // Closing remaining subscribers immediately releases native hardware sessions
  subSlow.close();
  assert.equal(nativePort.activeSessions.has(subSlow.previewSessionId), false);
  subBack.close();
  assert.equal(nativePort.activeSessions.size, 0);

  broker.close();
});

test("createVisionCapability enforces per-lens permissions, OS authorization states, and seamless foreground previewSessionId rebinding", async (t) => {
  const nativePort = new FakeNativeDeviceCamera();
  nativePort.permissionState = "undetermined";
  const broker = new VisionBroker();
  broker.attachNativePort(nativePort);
  t.after(() => {
    broker.close();
  });

  const frontOnlyManifest: PluginManifest = {
    id: "front-cam-plugin",
    version: "1.0.0",
    minHostApiVersion: 3,
    category: "vision_motion",
    icon: "camera",
    name: { "zh-CN": "前摄插件", "en-US": "Front Cam Plugin" },
    summary: { "zh-CN": "仅声明前置摄像头权限", "en-US": "Front camera permission only" },
    author: { name: "LULU" },
    permissions: ["camera.front"],
  };

  const scope = createEffectScope("test:front-cam", frontOnlyManifest.id);
  const vision = createVisionCapability(frontOnlyManifest, scope, broker)!;
  assert.ok(vision);

  // Accessing back camera without `camera.back` fails with ERR_PLUGIN_PERMISSION_DENIED
  await assert.rejects(
    () => vision.captureFrame({ facing: "back" }),
    (err: unknown) =>
      err instanceof PluginKernelError &&
      err.code === "ERR_PLUGIN_PERMISSION_DENIED" &&
      err.pluginId === "front-cam-plugin",
  );

  // Accessing front camera while OS permission is `undetermined` fails with ERR_CAMERA_PERMISSION_UNDETERMINED
  await assert.rejects(
    () => vision.captureFrame({ facing: "front" }),
    (err: unknown) =>
      err instanceof PluginKernelError && err.code === "ERR_CAMERA_PERMISSION_UNDETERMINED",
  );

  // Explicit permission grant unlocks capture and streaming
  const granted = await vision.requestPermission();
  assert.equal(granted, "granted");
  const snap = await vision.captureFrame({ facing: "front", maxDimension: 640 });
  assert.equal(snap.width, 640);
  assert.equal(nativePort.activeSessions.size, 0); // One-shot closes immediately

  let deliveredAfterResume = 0;
  const sub = await vision.subscribeFrames({ facing: "front", maxDimension: 640, maxFps: 10 }, () => {
    deliveredAfterResume += 1;
  });
  const initialPreviewId = sub.previewSessionId;
  assert.equal(nativePort.activeSessions.has(initialPreviewId), true);

  // App backgrounding immediately closes native camera sessions and blocks new captures
  broker.setForegroundActive(false);
  assert.equal(nativePort.activeSessions.size, 0);
  await assert.rejects(
    () => vision.captureFrame({ facing: "front" }),
    (err: unknown) =>
      err instanceof PluginKernelError && err.code === "ERR_DEVICE_CAMERA_BACKGROUNDED",
  );

  // Returning to foreground seamlessly re-opens hardware bound to the SAME previewSessionId
  deliveredAfterResume = 0;
  broker.setForegroundActive(true);
  await wait(120);
  assert.equal(nativePort.activeSessions.has(initialPreviewId), true);
  assert.equal(nativePort.openCalls.at(-1)?.requestedSessionId, initialPreviewId);
  assert.ok(deliveredAfterResume >= 1);

  // Disposing EffectScope automatically closes the camera stream
  await scope.dispose();
  assert.equal(nativePort.activeSessions.size, 0);
  broker.close();
});

test("Native string-formatted camera errors preserve stage and ERR_* code across FFI, and rapid foreground bounces do not starve in-flight subscribers", async (t) => {
  // Part A: Native string-formatted `[stage=... code=ERR_...]` preserves exact stage & code on PluginKernelError
  const failingPort = new FakeNativeDeviceCamera();
  failingPort.openSession = async () => {
    // Simulate QuickJS FFI rejection where only Error.message carries structured stage + code
    throw new Error(
      "[stage=native.ios.open code=ERR_DEVICE_CAMERA_NO_DEVICE] Camera lens (front) unavailable",
    );
  };
  const errBroker = new VisionBroker();
  errBroker.attachNativePort(failingPort);
  t.after(() => {
    errBroker.close();
  });

  const camManifest: PluginManifest = {
    id: "lens-probe",
    version: "1.0.0",
    minHostApiVersion: 3,
    category: "vision_motion",
    icon: "camera",
    name: { "zh-CN": "镜头探测", "en-US": "Lens Probe" },
    summary: { "zh-CN": "测试底层错误透传", "en-US": "Tests FFI error fidelity" },
    author: { name: "LULU" },
    permissions: ["camera.front"],
  };
  const errScope = createEffectScope("test:lens-probe", camManifest.id);
  const errVision = createVisionCapability(camManifest, errScope, errBroker)!;

  await assert.rejects(
    () => errVision.captureFrame({ facing: "front" }),
    (err: unknown) =>
      err instanceof PluginKernelError &&
      err.stage === "native.ios.open" &&
      err.code === "ERR_DEVICE_CAMERA_NO_DEVICE" &&
      err.message.includes("Camera lens (front) unavailable"),
  );
  await errScope.dispose();

  // Part B: Rapid `setForegroundActive(false)` -> `setForegroundActive(true)` while initial `openSession` is in flight
  let openAttempt = 0;
  let releaseFirstOpen!: (id: string) => void;
  const bouncePort = new FakeNativeDeviceCamera();
  const baseOpen = bouncePort.openSession.bind(bouncePort);
  bouncePort.openSession = async (facing, maxDimension, maxFps, sessionId) => {
    openAttempt += 1;
    if (openAttempt === 1) {
      return await new Promise<string>((resolve) => {
        releaseFirstOpen = resolve;
      });
    }
    return await baseOpen(facing, maxDimension, maxFps, sessionId);
  };

  const bounceBroker = new VisionBroker();
  bounceBroker.attachNativePort(bouncePort);
  t.after(() => {
    bounceBroker.close();
  });

  let framesDelivered = 0;
  const subPromise = bounceBroker.subscribeFrames(
    { facing: "front", maxDimension: 640, maxFps: 12 },
    () => {
      framesDelivered += 1;
    },
  );

  // Wait until attempt #1 is parked in flight, then bounce background -> foreground before #1 settles
  await wait(15);
  assert.equal(openAttempt, 1);
  bounceBroker.setForegroundActive(false);
  bounceBroker.setForegroundActive(true);

  // Resolve stale attempt #1 with the requested session ID AFTER attempt #2 already resumed in the new epoch
  const requestedId = bouncePort.openCalls[0]?.requestedSessionId ?? "bounced-session-id";
  releaseFirstOpen(requestedId);

  const sub = await subPromise;
  await wait(120);
  assert.equal(bouncePort.activeSessions.has(sub.previewSessionId), true);
  assert.ok(framesDelivered >= 1, `expected frames after rapid foreground bounce, got ${framesDelivered}`);

  sub.close();
  assert.equal(bouncePort.activeSessions.size, 0);
});

