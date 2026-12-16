import type { NativeCroppedPortrait, NativeDeviceCameraFacesFrame, NativeDeviceCameraPort,
  NativeDeviceMotionPort, NativeDeviceMotionSample, NativeLanHttpRequest,
  NativeLanRoomInfo, NativeLanRoomPort } from "../../shared/plugin-api/index.js";
import type { HostDeviceCameraPort, HostLanRoomPort, HostMotionPort } from "../native-ports.js";

export function platformDeviceCamera(port?: HostDeviceCameraPort | null): NativeDeviceCameraPort | null {
  // 原生模块未注册时返回 null；业务层据此关闭相机相关插件能力。
  if (!port) return null;
  const send = (command: object) => port.request(JSON.stringify(command));
  return {
    permission: () => JSON.parse(send({ type: "permission" })) as string,
    requestPermission: () => port.requestPermission(),
    openSession: (facing, dimension, fps, id) => port.openSession(facing, dimension, fps, id),
    openSample: port.openSample,
    reconfigureSession: (id, dimension, fps) => { send({ type: "reconfigure", id, dimension, fps }); },
    status: id => send({ type: "status", id }),
    captureFrame: (id, dimension, seq) => port.captureFrame(id, dimension, seq),
    captureFaces: async (id, seq) => JSON.parse(await port.captureFaces(id, seq)) as NativeDeviceCameraFacesFrame,
    captureCroppedPortrait: async (id, x, y, width, height, portraitId, dimension, quality) => {
      const crop = JSON.stringify({ id, x, y, width, height, portraitId, dimension, quality });
      return JSON.parse(await port.captureCroppedPortrait(crop)) as NativeCroppedPortrait;
    },
    deletePortrait: id => JSON.parse(send({ type: "deletePortrait", id })) as boolean,
    cameraHfovDeg: facing => JSON.parse(send({ type: "hfov", facing })) as number,
    closeSession: id => { send({ type: "close", id }); },
    setForeground: active => { send({ type: "foreground", active }); },
    stopAll: () => { send({ type: "stopAll" }); },
  };
}

export function platformLanRoom(port?: HostLanRoomPort | null): NativeLanRoomPort | null {
  if (!port) return null;
  const send = (command: object) => port.request(JSON.stringify(command));
  return {
    openRoom: async (id, preferredPort) => JSON.parse(await port.openRoom(id, preferredPort)) as NativeLanRoomInfo,
    nextRequest: async roomId => JSON.parse(await port.nextRequest(roomId)) as NativeLanHttpRequest,
    respondRequest: (roomId, requestId, status, contentType, cacheControl, body) => {
      send({ type: "respond", roomId, requestId, status, contentType, cacheControl, body });
    },
    notifyRevision: (roomId, revision) => { send({ type: "notify", roomId, revision }); },
    refreshAddresses: roomId => JSON.parse(send({ type: "refresh", roomId })) as NativeLanRoomInfo,
    closeRoom: roomId => { send({ type: "close", roomId }); },
    setForeground: active => { send({ type: "foreground", active }); },
    stopAll: () => { send({ type: "stopAll" }); },
  };
}

export function platformMotion(port?: HostMotionPort | null): NativeDeviceMotionPort | null {
  // 没有运动传感器原生端口时，依赖 IMU 的插件在运行时自动降级为不可用。
  if (!port) return null;
  const send = <T>(command: object) => JSON.parse(port.request(JSON.stringify(command))) as T;
  return {
    startSession: (rate, id) => port.startSession(rate, id),
    startSample: port.startSample,
    readNextSample: async (id, seq) => JSON.parse(await port.readNextSample(id, seq)) as NativeDeviceMotionSample,
    availability: () => send<string>({ type: "availability" }),
    status: sessionId => send<string>({ type: "status", sessionId }),
    latestSample: sessionId => send<NativeDeviceMotionSample>({ type: "latest", sessionId }),
    resetHeading: (sessionId, headingDeg) => send<NativeDeviceMotionSample>({ type: "reset", sessionId, headingDeg }),
    stopSession: sessionId => { send({ type: "stop", sessionId }); },
    setForeground: active => { send({ type: "foreground", active }); },
    stopAll: () => { send({ type: "stopAll" }); },
  };
}
