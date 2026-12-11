import assert from "node:assert/strict";
import { test } from "node:test";
import { miotCameraError } from "@lulu/home-assistant";
import { projectRuntimeFailure } from "../../shared/protocol/failures.js";
import { failureMessage } from "../../ui/client/host-error.js";
import { extraZh } from "../../shared/i18n/extra-catalog.js";

test("a nested failure with its own code displays no placeholder", () => {
  // 相机错误现在带 stage/code；会话层再包一层命令失败，展示仍不能出现 "(null)"。
  const inner = Object.assign(
    new Error("miot_camera_unsupported"),
    projectRuntimeFailure("home.command", miotCameraError("unsupported"), text => text),
  );
  const failure = projectRuntimeFailure(
    "business.command",
    Object.assign(new Error("Mobile command home.control failed"), {
      stage: "client.command",
      code: "ERR_MOBILE_COMMAND_FAILED",
      cause: inner,
    }),
    text => text,
  );
  assert.equal(failure.cause?.code, "ERR_MIOT_CAMERA_UNSUPPORTED");
  const message = failureMessage(failure, text => extraZh[text as keyof typeof extraZh] ?? text);
  assert.ok(!message.includes("(null)"), message);
  assert.ok(message.includes("该设备不可预览"), message);
});
