import assert from "node:assert/strict";
import test from "node:test";
import { VisionBroker } from "../../business/capabilities/device-camera.js";
import { MotionBroker } from "../../business/capabilities/device-motion.js";
import { LanRoomBroker } from "../../business/capabilities/lan-room.js";
import { waitFor } from "../helpers/async.js";
import {
  LifecycleCameraPort,
  LifecycleLanPort,
  LifecycleMotionPort,
} from "../helpers/native-ports.js";

const waitForBroker = (predicate: () => boolean) =>
  waitFor(predicate, 1_000, { message: "Timed out waiting for native broker state" });

function captureConsoleErrors<T>(run: () => T): { result: T; errors: unknown[][] } {
  const errors: unknown[][] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    errors.push(args);
  };
  try {
    return { result: run(), errors };
  } finally {
    console.error = original;
  }
}


test("VisionBroker keeps native replacement order, retains subscribers across detach, and never disposes a replaced port", async () => {
  const log: string[] = [];
  const first = new LifecycleCameraPort(log, "first");
  const second = new LifecycleCameraPort(log, "second");
  const broker = new VisionBroker();
  try {
    broker.attachNativePort(first);
    assert.deepEqual(log.splice(0), ["first.setForeground:true"]);

    const sub = await broker.subscribeFrames(
      { facing: "front", includeJpeg: false, maxFps: 5 },
      () => {},
    );
    const sessionId = sub.previewSessionId;
    assert.deepEqual(log.splice(0), [`first.openSession:${sessionId}`]);

    broker.attachNativePort(first);
    assert.deepEqual(log.splice(0), ["first.setForeground:true"]);
    assert.equal(first.stopAllCalls, 0, "attaching the same port must not stop it");

    broker.attachNativePort(second);
    assert.deepEqual(log.splice(0), [
      `first.closeSession:${sessionId}`,
      "first.stopAll",
      "second.setForeground:true",
      `second.openSession:${sessionId}`,
    ]);
    assert.equal(first.disposeCalls, 0, "camera replacement only stops the previous port");
    await waitForBroker(() => second.activeSessions.has(sessionId));

    broker.attachNativePort(null);
    assert.deepEqual(log.splice(0), [
      `second.closeSession:${sessionId}`,
      "second.stopAll",
    ]);
    assert.equal(second.disposeCalls, 0, "camera detach only stops the previous port");

    broker.attachNativePort(second);
    assert.deepEqual(log.splice(0), [
      "second.setForeground:true",
      `second.openSession:${sessionId}`,
    ]);
    await waitForBroker(() => second.activeSessions.has(sessionId));

    sub.close();
    assert.deepEqual(log.splice(0), [`second.closeSession:${sessionId}`]);
  } finally {
    broker.close();
  }
});

test("VisionBroker close clears subscribers and skips dispose when stopAll fails", async () => {
  const log: string[] = [];
  const port = new LifecycleCameraPort(log, "camera");
  const failure = Object.assign(new Error("camera stop failed"), { code: "ERR_NATIVE_CAMERA_STOP" });
  port.stopAllError = failure;
  const broker = new VisionBroker();
  broker.attachNativePort(port);
  const sub = await broker.subscribeFrames(
    { facing: "front", includeJpeg: false, maxFps: 5 },
    () => {},
  );
  const sessionId = sub.previewSessionId;
  log.length = 0;

  const { errors } = captureConsoleErrors(() => broker.close());

  assert.deepEqual(log, [`camera.closeSession:${sessionId}`, "camera.stopAll"]);
  assert.equal(port.disposeCalls, 0, "a failed stopAll must skip dispose");
  assert.deepEqual(errors, [["[native.cleanup] device-camera", failure]]);

  log.length = 0;
  broker.close();
  sub.close();
  assert.deepEqual(log, [], "close must be idempotent and subscriptions must already be closed");
});

test("MotionBroker keeps same-port attach side-effect free, restarts once on foreground, and disposes only on replacement or close", async () => {
  const log: string[] = [];
  const first = new LifecycleMotionPort(log, "first");
  const second = new LifecycleMotionPort(log, "second");
  const broker = new MotionBroker();
  try {
    broker.attachNativePort(first);
    assert.deepEqual(log.splice(0), ["first.setForeground:true"]);

    const sub = await broker.subscribeHeading({ rateHz: 50 }, () => {});
    const firstSession = [...first.activeSessions][0]!;
    assert.deepEqual(log.splice(0), [`first.startSession:${firstSession}`]);

    broker.attachNativePort(first);
    assert.deepEqual(log.splice(0), ["first.setForeground:true"]);
    assert.equal(first.stopAllCalls, 0, "attaching the same port must not stop it");
    assert.deepEqual([...first.activeSessions], [firstSession]);

    broker.setForegroundActive(false);
    assert.deepEqual(log.splice(0), [
      "first.setForeground:false",
      `first.stopSession:${firstSession}`,
    ]);

    broker.setForegroundActive(true);
    const resumedSession = [...first.activeSessions][0]!;
    assert.deepEqual(log.splice(0), [
      "first.setForeground:true",
      `first.startSession:${resumedSession}`,
    ]);
    // Foreground resume is fire-and-forget; let the opened session become active before replacing.
    await new Promise((resolve) => setTimeout(resolve, 5));

    broker.attachNativePort(second);
    const replacementSession = [...second.activeSessions][0]!;
    assert.deepEqual(log.splice(0), [
      `first.stopSession:${resumedSession}`,
      "first.stopAll",
      "first.dispose",
      "second.setForeground:true",
      `second.startSession:${replacementSession}`,
    ]);
    await new Promise((resolve) => setTimeout(resolve, 5));

    sub.close();
    assert.deepEqual(log.splice(0), [`second.stopSession:${replacementSession}`]);
  } finally {
    broker.close();
  }
});

test("MotionBroker close clears subscribers and skips dispose when stopAll fails", async () => {
  const log: string[] = [];
  const port = new LifecycleMotionPort(log, "motion");
  const failure = Object.assign(new Error("motion stop failed"), { code: "ERR_NATIVE_MOTION_STOP" });
  port.stopAllError = failure;
  const broker = new MotionBroker();
  broker.attachNativePort(port);
  const sub = await broker.subscribeHeading({ rateHz: 50 }, () => {});
  const sessionId = [...port.activeSessions][0]!;
  log.length = 0;

  const { errors } = captureConsoleErrors(() => broker.close());

  assert.deepEqual(log, [`motion.stopSession:${sessionId}`, "motion.stopAll"]);
  assert.equal(port.disposeCalls, 0, "a failed stopAll must skip dispose");
  assert.deepEqual(errors, [["[native.cleanup] device-motion", failure]]);

  log.length = 0;
  broker.close();
  sub.close();
  assert.deepEqual(log, []);
});

test("LanRoomBroker keeps same-port attach side-effect free, drops rooms on replacement, and stops a port attached after close", async () => {
  const log: string[] = [];
  const first = new LifecycleLanPort(log, "first");
  const second = new LifecycleLanPort(log, "second");
  const late = new LifecycleLanPort(log, "late");
  const broker = new LanRoomBroker();
  const openRoom = () =>
    broker.openRoom({
      onRequest: () => ({ status: 200, contentType: "application/json", body: "{}" }),
    });

  broker.attachNativePort(first);
  assert.deepEqual(log.splice(0), ["first.setForeground:true"]);

  const room = await openRoom();
  assert.deepEqual(log.splice(0), [`first.openRoom:${room.roomId}`]);

  broker.attachNativePort(first);
  assert.deepEqual(log.splice(0), ["first.setForeground:true"]);
  assert.equal(first.stopAllCalls, 0, "attaching the same port must not stop it");

  broker.attachNativePort(second);
  assert.deepEqual(log.splice(0), [
    `first.closeRoom:${room.roomId}`,
    "first.stopAll",
    "first.dispose",
    "second.setForeground:true",
  ]);

  const secondRoom = await openRoom();
  assert.deepEqual(log.splice(0), [`second.openRoom:${secondRoom.roomId}`]);
  await secondRoom.close();
  assert.deepEqual(log.splice(0), [`second.closeRoom:${secondRoom.roomId}`]);

  const closingRoom = await openRoom();
  assert.deepEqual(log.splice(0), [`second.openRoom:${closingRoom.roomId}`]);
  broker.close();
  assert.deepEqual(log.splice(0), [
    `second.closeRoom:${closingRoom.roomId}`,
    "second.stopAll",
    "second.dispose",
  ]);

  broker.attachNativePort(late);
  assert.deepEqual(log.splice(0), ["late.stopAll", "late.dispose"]);
});

test("LanRoomBroker close releases rooms and skips dispose when stopAll fails", async () => {
  const log: string[] = [];
  const port = new LifecycleLanPort(log, "lan");
  const failure = Object.assign(new Error("lan stop failed"), { code: "ERR_NATIVE_LAN_STOP" });
  port.stopAllError = failure;
  const broker = new LanRoomBroker();
  broker.attachNativePort(port);
  const room = await broker.openRoom({
    onRequest: () => ({ status: 200, contentType: "application/json", body: "{}" }),
  });
  log.length = 0;

  const { errors } = captureConsoleErrors(() => broker.close());

  assert.deepEqual(log, [`lan.closeRoom:${room.roomId}`, "lan.stopAll"]);
  assert.equal(port.disposeCalls, 0, "a failed stopAll must skip dispose");
  assert.deepEqual(errors, [["[native.cleanup] lan-room", failure]]);

  log.length = 0;
  broker.close();
  assert.deepEqual(log, []);
});
