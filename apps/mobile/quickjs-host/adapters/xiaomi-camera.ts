import type { CameraFrame, NativeCamera } from "../../business/capabilities/camera.js";
import type { HostXiaomiAsyncCommand, HostXiaomiCommand, HostXiaomiCameraPort } from "../native-ports.js";

export function platformXiaomiCamera(port?: HostXiaomiCameraPort | null): NativeCamera | undefined {
  if (!port) return undefined;
  const send = <T = string>(command: HostXiaomiAsyncCommand) => port.send<T>(command);
  // 取消、关闭等命令走同步 request，必须在调用返回前送达原生侧，避免资源继续占用。
  const request = <T = string>(command: HostXiaomiCommand) => port.request<T>(command);
  return {
    initialize: () => send({ type: "initialize" }),
    login: (account, password, region) => send({ type: "login", account, password, region }),
    submit: answer => send({ type: "submit", answer }),
    resumeLogin: () => send({ type: "resumeLogin" }),
    refreshCaptcha: () => send({ type: "refreshCaptcha" }),
    resendTicket: () => send({ type: "resendTicket" }),
    cancelLogin: () => { request({ type: "cancelLogin" }); },
    logout: async () => { await send({ type: "logout" }); },
    openPreview: did => send({ type: "openPreview", did }),
    closePreview: id => { request({ type: "closePreview", id }); },
    panTilt: async (did, direction) => { await send({ type: "panTilt", did, direction }); },
    beginCapture: did => request({ type: "beginCapture", did }),
    cancelCapture: id => { request({ type: "cancelCapture", id }); },
    captureDevice: id => send<CameraFrame>({ type: "captureDevice", id }),
    stopAll: () => { request({ type: "stopAll" }); },
  };
}
