import type { MiotDevice } from "../miot/miot-http-client.js";
import type { MiotSpec } from "../miot/miot-spec-resolver.js";

/** User-facing reasons, one per `miot_camera_*` catalog id. Cancellation is
 * control flow, not a failure, so it stays a plain `Error`. */
export type MiotCameraFailure = "unsupported" | "off";

/** The message is the catalog id itself: the failure crosses the host boundary
 * and the UI reads `message` as the reason, so a bare token would not translate. */
export const miotCameraError = (reason: MiotCameraFailure) =>
  Object.assign(new Error(`miot_camera_${reason}`), {
    stage: "camera.miot",
    code: `ERR_MIOT_CAMERA_${reason.toUpperCase()}`,
  });

/** Cameras are discovered from the MIoT inventory so the app can offer its
 * native MISS/CS2 preview. Media never goes through MIoT spec actions. */
export function isMiotCamera(device: MiotDevice, spec: MiotSpec): boolean {
  return device.model.includes(".camera.") || spec.deviceType === "camera";
}
