import assert from "node:assert/strict";
import { test } from "node:test";
import type { DatabaseSync } from "node:sqlite";
import { miotCameraError } from "@lulu/home-assistant";
import type { HomeRuntime } from "../../business/home/runtime.js";
import { createHomeTools } from "../../business/home/tools.js";

test("capture_home_camera returns the native JPEG as an image block plus metadata", async () => {
  const calls: Array<{ deviceId: string; connectionId: string }> = [];
  const home = {
    captureCamera: async (deviceId: string, connectionId: string) => {
      calls.push({ deviceId, connectionId });
      return {
        data: "ZmFrZS1qcGVn",
        mimeType: "image/jpeg",
        width: 640,
        height: 360,
        receivedAt: "2026-12-10T00:00:00.000Z",
      };
    },
  } as unknown as HomeRuntime;
  const tools = createHomeTools({
    home,
    database: {} as DatabaseSync,
    getActiveTaskId: () => "task-camera",
  });
  const capture = tools.find(tool => tool.name === "capture_home_camera")!;
  const result = await capture.execute("call-1", { connectionId: "conn-1", deviceId: "camera-1" });

  assert.deepEqual(calls, [{ deviceId: "camera-1", connectionId: "conn-1" }]);
  const text = result.content.find(item => item.type === "text")!;
  assert.deepEqual(JSON.parse(text.text), {
    deviceId: "camera-1",
    width: 640,
    height: 360,
    mimeType: "image/jpeg",
    receivedAt: "2026-12-10T00:00:00.000Z",
  });
  const image = result.content.find(item => item.type === "image")!;
  assert.equal(image.data, "ZmFrZS1qcGVn");
  assert.equal(image.mimeType, "image/jpeg");
});

test("capture_home_camera returns the runtime failure as structured evidence", async () => {
  const home = {
    captureCamera: async () => {
      throw miotCameraError("off");
    },
  } as unknown as HomeRuntime;
  const tools = createHomeTools({
    home,
    database: {} as DatabaseSync,
    getActiveTaskId: () => "task-camera",
  });
  const capture = tools.find(tool => tool.name === "capture_home_camera")!;
  const result = await capture.execute("call-2", { connectionId: "conn-1", deviceId: "camera-1" });
  const payload = JSON.parse(result.content.find(item => item.type === "text")!.text);
  assert.equal(result.isError, true);
  assert.deepEqual(payload.failure, {
    stage: "camera.miot",
    code: "ERR_MIOT_CAMERA_OFF",
    reason: "miot_camera_off",
  });
});
