import assert from "node:assert/strict";
import { test } from "node:test";
import type { NativeQuietHoursSnapshot, NativeScheduleNotification, NativeUpcomingAlarm } from "@lulu/runtime/schedule";
import { platformDeviceCamera, platformLanRoom, platformMotion } from "../quickjs-host/adapters/plugin-ports.js";
import { platformSchedule } from "../quickjs-host/adapters/schedule-native.js";
import { platformXiaomiCamera } from "../quickjs-host/adapters/xiaomi-camera.js";
import type {
  HostDeviceCameraCommand,
  HostDeviceCameraCrop,
  HostDeviceCameraPort,
  HostLanRoomCommand,
  HostLanRoomPort,
  HostMotionCommand,
  HostMotionPort,
  HostScheduleCommand,
  HostSchedulePort,
  HostXiaomiAsyncCommand,
  HostXiaomiCameraPort,
  HostXiaomiCommand,
} from "../quickjs-host/native-ports.js";
import type {
  NativeCroppedPortrait,
  NativeDeviceCameraFacesFrame,
  NativeDeviceMotionSample,
  NativeLanHttpRequest,
  NativeLanRoomInfo,
} from "../shared/plugin-api/index.js";
import type { CameraFrame } from "../business/capabilities/camera.js";

test("native ports are absent when the host does not provide them", () => {
  assert.equal(platformSchedule(null), null);
  assert.equal(platformMotion(null), null);
  assert.equal(platformLanRoom(null), null);
  assert.equal(platformDeviceCamera(null), null);
  assert.equal(platformXiaomiCamera(null), undefined);
});

test("schedule adapter maps JS commands and decodes drained events", async () => {
  const alarms: NativeUpcomingAlarm[] = [
    { ruleId: "r1", title: "Title", body: "Body", triggerAtMs: 1_000, silent: false },
  ];
  const snapshot: NativeQuietHoursSnapshot = {
    quietHoursEnabled: true,
    windows: [{ id: "w1", startMinute: 1_380, endMinute: 420, daysOfWeek: [1, 2], enabled: true }],
  };
  const notification: NativeScheduleNotification = {
    id: "n1", ruleId: "r1", runId: "run-1", sessionId: "s-1", title: "Title", body: "Body", silent: false,
  };
  const commands: HostScheduleCommand[] = [];
  let permissionRequests = 0;
  const port: HostSchedulePort = {
    async request<T>(command: HostScheduleCommand): Promise<T> {
      commands.push(command);
      switch (command.type) {
        case "permissionStatus":
          return "granted" as T;
        case "exactAlarmStatus":
          return { mode: "exact", degraded: false, canOpenSettings: true, reason: "" } as T;
        case "beginIosBackgroundGrace":
          return (command.label === "empty" ? "" : "grace-1") as T;
        case "drainEvents":
          return [
            {
              kind: "notification_tapped", ruleId: "r1", notificationId: "n1", handle: "run-9",
              payloadJson: JSON.stringify({ sessionId: "s-1" }), occurredAtMs: 5_000,
            },
            { kind: "unknown_kind", ruleId: "r2", notificationId: "", handle: "", payloadJson: "", occurredAtMs: 0 },
            {
              kind: "alarm_fired", ruleId: "r3", notificationId: "n3", handle: "",
              payloadJson: JSON.stringify({ posted: false, error: "ERR_POST_DENIED: blocked" }), occurredAtMs: 0,
            },
          ] as T;
        default:
          return null as T;
      }
    },
    async requestPermission() {
      permissionRequests += 1;
      return "denied";
    },
  };
  const schedule = platformSchedule(port)!;
  assert.deepEqual(await schedule.port.permissionStatus(), {
    notification: "granted", exactAlarmAllowed: true, exactAlarmDegraded: false,
  });
  assert.deepEqual(await schedule.port.requestPermission(), {
    notification: "denied", exactAlarmAllowed: true, exactAlarmDegraded: false,
  });
  assert.equal(permissionRequests, 1);

  await schedule.port.syncUpcomingAlarms(alarms);
  await schedule.port.cancelAlarm("r1");
  await schedule.port.syncQuietHours(snapshot);
  await schedule.port.postNotification(notification);
  await schedule.port.setAndroidKeepAlive({ active: true, hasRunningCheck: true, nextTriggerAtMs: null });
  assert.equal(await schedule.port.beginIosBackgroundGrace("scan"), "grace-1");
  assert.equal(await schedule.port.beginIosBackgroundGrace("empty"), null);
  await schedule.port.endIosBackgroundGrace("grace-1");
  await schedule.setForeground(false);
  assert.deepEqual(await schedule.port.drainEvents(), [
    { kind: "notification_tapped", ruleId: "r1", runId: "run-9", sessionId: "s-1", timestampMs: 5_000 },
    {
      kind: "alarm_fired", ruleId: "r3",
      notificationFailure: { stage: "schedule_native.android.alarmPost", code: "ERR_POST_DENIED", reason: "ERR_POST_DENIED: blocked" },
    },
  ]);

  assert.deepEqual(commands, [
    { type: "permissionStatus" },
    { type: "exactAlarmStatus" },
    { type: "exactAlarmStatus" },
    { type: "syncUpcomingAlarms", alarms },
    { type: "cancelAlarm", ruleId: "r1" },
    { type: "syncQuietHours", snapshot },
    { type: "postNotification", payload: notification },
    { type: "setAndroidKeepAlive", active: true, hasRunningCheck: true, nextTriggerAtMs: null },
    { type: "beginIosBackgroundGrace", label: "scan" },
    { type: "beginIosBackgroundGrace", label: "empty" },
    { type: "endIosBackgroundGrace", handle: "grace-1" },
    { type: "setForeground", active: false },
    { type: "drainEvents" },
  ]);
  assert.equal(commands[3].type === "syncUpcomingAlarms" && commands[3].alarms, alarms);
  assert.equal(commands[5].type === "syncQuietHours" && commands[5].snapshot, snapshot);
  assert.equal(commands[6].type === "postNotification" && commands[6].payload, notification);
});

test("motion adapter forwards commands without JSON strings", async () => {
  const sample: NativeDeviceMotionSample = {
    seq: 1, headingDeg: 10, deltaDeg: 1, yawDeg: 2, pitchDeg: 3, rollDeg: 4,
    qw: 1, qx: 0, qy: 0, qz: 0, monotonicMs: 500, sensorKind: "rotation", accuracy: 3,
  };
  const commands: HostMotionCommand[] = [];
  const port: HostMotionPort = {
    async startSession(rate, id) {
      return `${id}:${rate}`;
    },
    async readNextSample(_id, seq) {
      return { ...sample, seq };
    },
    request<T>(command: HostMotionCommand): T {
      commands.push(command);
      switch (command.type) {
        case "availability":
          return "available" as T;
        case "status":
          return "running" as T;
        case "latest":
        case "reset":
          return sample as T;
        default:
          return null as T;
      }
    },
  };
  const motion = platformMotion(port)!;
  assert.equal(motion.availability(), "available");
  assert.equal(motion.status("s-1"), "running");
  assert.deepEqual(motion.latestSample("s-1"), sample);
  assert.deepEqual(motion.resetHeading("s-1", 90), sample);
  motion.stopSession("s-1");
  motion.setForeground(true);
  motion.stopAll();
  assert.equal(await motion.startSession(50, "s-1"), "s-1:50");
  assert.equal((await motion.readNextSample("s-1", 4)).seq, 4);
  assert.deepEqual(commands, [
    { type: "availability" },
    { type: "status", sessionId: "s-1" },
    { type: "latest", sessionId: "s-1" },
    { type: "reset", sessionId: "s-1", headingDeg: 90 },
    { type: "stop", sessionId: "s-1" },
    { type: "foreground", active: true },
    { type: "stopAll" },
  ]);
});

test("lan room adapter returns JS objects directly from the native port", async () => {
  const info: NativeLanRoomInfo = { roomId: "room-1", port: 54120, lanIpv4: "192.168.1.5", baseUrl: "http://192.168.1.5:54120" };
  const request: NativeLanHttpRequest = {
    requestId: "q1", method: "GET", path: "/", queryJson: "{}", headersJson: "{}", bodyText: "", remoteAddr: "192.168.1.9",
  };
  const openCalls: Array<[string, number | undefined]> = [];
  const commands: HostLanRoomCommand[] = [];
  const port: HostLanRoomPort = {
    async openRoom(id, preferredPort) {
      openCalls.push([id, preferredPort]);
      return info;
    },
    async nextRequest(roomId) {
      assert.equal(roomId, "room-1");
      return request;
    },
    request<T>(command: HostLanRoomCommand): T {
      commands.push(command);
      return (command.type === "refresh" ? info : null) as T;
    },
  };
  const lan = platformLanRoom(port)!;
  assert.equal(await lan.openRoom("room-1", 54120), info);
  assert.equal(await lan.nextRequest("room-1"), request);
  assert.equal(lan.refreshAddresses("room-1"), info);
  lan.respondRequest("room-1", "q1", 200, "text/plain", "no-store", "ok");
  lan.notifyRevision("room-1", 7);
  lan.closeRoom("room-1");
  lan.setForeground(false);
  lan.stopAll();
  assert.deepEqual(openCalls, [["room-1", 54120]]);
  assert.deepEqual(commands, [
    { type: "refresh", roomId: "room-1" },
    { type: "respond", roomId: "room-1", requestId: "q1", status: 200, contentType: "text/plain", cacheControl: "no-store", body: "ok" },
    { type: "notify", roomId: "room-1", revision: 7 },
    { type: "close", roomId: "room-1" },
    { type: "foreground", active: false },
    { type: "stopAll" },
  ]);
});

test("device camera adapter passes structured crop and frame payloads", async () => {
  const faces: NativeDeviceCameraFacesFrame = {
    width: 320, height: 180, facing: "front", capturedAtMs: 10, seq: 2,
    faces: [{ trackId: 1, offsetX: 0, offsetY: 0, width: 0.2, height: 0.3, confidence: 0.9 }],
  };
  const portrait: NativeCroppedPortrait = { uri: "file:///portrait.jpg", portraitId: "p1", width: 100, height: 120, byteLength: 2_048 };
  const frame = { jpeg: new Uint8Array([1, 2]), width: 320, height: 180, facing: "front", capturedAtMs: 10, seq: 3 };
  const crops: HostDeviceCameraCrop[] = [];
  const commands: HostDeviceCameraCommand[] = [];
  const port: HostDeviceCameraPort = {
    async requestPermission() {
      return "granted";
    },
    async openSession(facing, dimension, fps, id) {
      return `${facing}:${dimension}:${fps}:${id}`;
    },
    async captureFrame(_id, _dimension, seq) {
      return { ...frame, seq };
    },
    async captureFaces(_id, seq) {
      return { ...faces, seq };
    },
    async captureCroppedPortrait(crop) {
      crops.push(crop);
      return portrait;
    },
    request<T>(command: HostDeviceCameraCommand): T {
      commands.push(command);
      switch (command.type) {
        case "permission":
          return "granted" as T;
        case "status":
          return "ready" as T;
        case "deletePortrait":
          return true as T;
        case "hfov":
          return 71.5 as T;
        default:
          return null as T;
      }
    },
  };
  const camera = platformDeviceCamera(port)!;
  assert.equal(camera.permission(), "granted");
  assert.equal(await camera.requestPermission(), "granted");
  assert.equal(await camera.openSession("front", 640, 30, "cam-1"), "front:640:30:cam-1");
  camera.reconfigureSession("cam-1", 320, 15);
  assert.equal(camera.status("cam-1"), "ready");
  assert.deepEqual(await camera.captureFrame("cam-1", 320, 2), { ...frame, seq: 2 });
  assert.deepEqual(await camera.captureFaces?.("cam-1", 1), { ...faces, seq: 1 });
  assert.equal(await camera.captureCroppedPortrait?.("cam-1", 0.1, 0.2, 0.5, 0.6, "p1", 320, 85), portrait);
  assert.deepEqual(crops, [
    { id: "cam-1", x: 0.1, y: 0.2, width: 0.5, height: 0.6, portraitId: "p1", dimension: 320, quality: 85 },
  ]);
  assert.equal(camera.deletePortrait?.("p1"), true);
  assert.equal(camera.cameraHfovDeg?.("front"), 71.5);
  camera.closeSession("cam-1");
  camera.setForeground(true);
  camera.stopAll();
  assert.deepEqual(commands, [
    { type: "permission" },
    { type: "reconfigure", id: "cam-1", dimension: 320, fps: 15 },
    { type: "status", id: "cam-1" },
    { type: "deletePortrait", id: "p1" },
    { type: "hfov", facing: "front" },
    { type: "close", id: "cam-1" },
    { type: "foreground", active: true },
    { type: "stopAll" },
  ]);
  assert.equal(await platformDeviceCamera(null), null);
});

test("xiaomi camera adapter sends structured commands and returns the capture frame object", async () => {
  const frame: CameraFrame = {
    data: "AQID", mimeType: "image/jpeg", width: 640, height: 480, receivedAt: "2026-01-01T00:00:00Z",
  };
  const asyncCalls: HostXiaomiAsyncCommand[] = [];
  const syncCalls: HostXiaomiCommand[] = [];
  const port: HostXiaomiCameraPort = {
    async send<T>(command: HostXiaomiAsyncCommand): Promise<T> {
      asyncCalls.push(command);
      switch (command.type) {
        case "initialize":
          return "ready" as T;
        case "login":
          return "ticket-1" as T;
        case "submit":
          return "accepted" as T;
        case "resumeLogin":
          return "resumed" as T;
        case "refreshCaptcha":
          return "captcha" as T;
        case "resendTicket":
          return "resent" as T;
        case "openPreview":
          return "preview-1" as T;
        case "captureDevice":
          return frame as T;
        default:
          return null as T;
      }
    },
    request<T>(command: HostXiaomiCommand): T {
      syncCalls.push(command);
      return (command.type === "beginCapture" ? "capture-1" : null) as T;
    },
  };
  const camera = platformXiaomiCamera(port)!;
  assert.equal(await camera.initialize(), "ready");
  assert.equal(await camera.login("user", "secret", "cn"), "ticket-1");
  assert.equal(await camera.submit("answer"), "accepted");
  assert.equal(await camera.resumeLogin(), "resumed");
  assert.equal(await camera.refreshCaptcha(), "captcha");
  assert.equal(await camera.resendTicket(), "resent");
  camera.cancelLogin();
  await camera.logout();
  assert.equal(await camera.openPreview("did-1"), "preview-1");
  camera.closePreview("preview-1");
  await camera.panTilt("did-1", "up");
  assert.equal(camera.beginCapture("did-1"), "capture-1");
  camera.cancelCapture("capture-1");
  assert.deepEqual(await camera.captureDevice("capture-1"), frame);
  camera.stopAll();
  assert.deepEqual(asyncCalls, [
    { type: "initialize" },
    { type: "login", account: "user", password: "secret", region: "cn" },
    { type: "submit", answer: "answer" },
    { type: "resumeLogin" },
    { type: "refreshCaptcha" },
    { type: "resendTicket" },
    { type: "logout" },
    { type: "openPreview", did: "did-1" },
    { type: "panTilt", did: "did-1", direction: "up" },
    { type: "captureDevice", id: "capture-1" },
  ]);
  assert.deepEqual(syncCalls, [
    { type: "cancelLogin" },
    { type: "closePreview", id: "preview-1" },
    { type: "beginCapture", did: "did-1" },
    { type: "cancelCapture", id: "capture-1" },
    { type: "stopAll" },
  ]);
});
