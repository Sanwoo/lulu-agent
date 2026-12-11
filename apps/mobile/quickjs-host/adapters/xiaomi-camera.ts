import type { CameraFrame, NativeCamera } from "../../business/capabilities/camera.js";

declare const __lulu_xiaomi_camera: {
  send(command: string): Promise<string>;
  request(command: string): string;
} | undefined;

export function platformXiaomiCamera(): NativeCamera | undefined {
  if (typeof __lulu_xiaomi_camera === "undefined") return undefined;
  const port = __lulu_xiaomi_camera;
  const send = (command: object) => port.send(JSON.stringify(command));
  // 取消、关闭等命令走同步 request，必须在调用返回前送达原生侧，避免资源继续占用。
  const request = (command: object) => port.request(JSON.stringify(command));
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
    captureDevice: async id => JSON.parse(await send({ type: "captureDevice", id })) as CameraFrame,
    stopAll: () => { request({ type: "stopAll" }); },
  };
}
