import type { NativeCompatHost } from "../../../packages/node-compat/src/host/native-host.js";
import type { NativeCroppedPortrait, NativeDeviceCameraFacesFrame, NativeDeviceCameraFrame, NativeDeviceMotionSample, NativeLanHttpRequest, NativeLanRoomInfo } from "../shared/plugin-api/index.js";
import type { VoiceAudioPort } from "../business/voice/types.js";
import type {
  NativeQuietHoursSnapshot,
  NativeScheduleNotification,
  NativeUpcomingAlarm,
} from "@lulu/runtime/schedule";

/** Raw native ports injected by the Rust host as the fifth argument to
 * `openBusinessRuntime`. Shapes mirror `apps/mobile/host/src/ports/*`. */
export interface HostAudioPort extends VoiceAudioPort {}

export type HostScheduleCommand =
  | { type: "permissionStatus" }
  | { type: "exactAlarmStatus" }
  | { type: "openExactAlarmSettings" }
  | { type: "syncUpcomingAlarms"; alarms: readonly NativeUpcomingAlarm[] }
  | { type: "cancelAlarm"; ruleId: string }
  | { type: "syncQuietHours"; snapshot: NativeQuietHoursSnapshot }
  | { type: "postNotification"; payload: NativeScheduleNotification }
  | { type: "setAndroidKeepAlive"; active: boolean; hasRunningCheck: boolean; nextTriggerAtMs?: number | null }
  | { type: "beginIosBackgroundGrace"; label: string }
  | { type: "endIosBackgroundGrace"; handle: string }
  | { type: "drainEvents" }
  | { type: "setForeground"; active: boolean };

export interface HostSchedulePort {
  request<T = unknown>(command: HostScheduleCommand): Promise<T>;
  requestPermission(): Promise<string>;
}

export type HostMotionCommand =
  | { type: "availability" }
  | { type: "status"; sessionId: string }
  | { type: "latest"; sessionId: string }
  | { type: "reset"; sessionId: string; headingDeg: number }
  | { type: "stop"; sessionId: string }
  | { type: "foreground"; active: boolean }
  | { type: "stopAll" };

export interface HostMotionPort {
  startSession(rate: number, id: string): Promise<string>;
  startSample?(rate: number, id: string): Promise<string>;
  readNextSample(id: string, seq: number): Promise<NativeDeviceMotionSample>;
  request<T = unknown>(command: HostMotionCommand): T;
}

export type HostDeviceCameraCommand =
  | { type: "permission" }
  | { type: "reconfigure"; id: string; dimension: number; fps: number }
  | { type: "status"; id: string }
  | { type: "deletePortrait"; id: string }
  | { type: "hfov"; facing: string }
  | { type: "close"; id: string }
  | { type: "foreground"; active: boolean }
  | { type: "stopAll" };

export interface HostDeviceCameraCrop {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  portraitId: string;
  dimension: number;
  quality: number;
}

export interface HostDeviceCameraPort {
  requestPermission(): Promise<string>;
  openSession(facing: string, dimension: number, fps: number, id: string): Promise<string>;
  openSample?(facing: string, dimension: number, fps: number, id: string): Promise<string>;
  captureFrame(id: string, dimension: number, seq: number): Promise<NativeDeviceCameraFrame>;
  captureFaces(id: string, seq: number): Promise<NativeDeviceCameraFacesFrame>;
  captureCroppedPortrait(crop: HostDeviceCameraCrop): Promise<NativeCroppedPortrait>;
  request<T = unknown>(command: HostDeviceCameraCommand): T;
}

export type HostLanRoomCommand =
  | { type: "respond"; roomId: string; requestId: string; status: number; contentType: string; cacheControl: string; body: string }
  | { type: "notify"; roomId: string; revision: number }
  | { type: "refresh"; roomId: string }
  | { type: "close"; roomId: string }
  | { type: "foreground"; active: boolean }
  | { type: "stopAll" };

export interface HostLanRoomPort {
  openRoom(id: string, preferredPort?: number): Promise<NativeLanRoomInfo>;
  nextRequest(roomId: string): Promise<NativeLanHttpRequest>;
  request<T = unknown>(command: HostLanRoomCommand): T;
}

export type HostXiaomiAsyncCommand =
  | { type: "initialize" }
  | { type: "login"; account: string; password: string; region: string }
  | { type: "submit"; answer: string }
  | { type: "resumeLogin" }
  | { type: "refreshCaptcha" }
  | { type: "resendTicket" }
  | { type: "logout" }
  | { type: "openPreview"; did: string }
  | { type: "panTilt"; did: string; direction: string }
  | { type: "captureDevice"; id: string };

export type HostXiaomiCommand =
  | { type: "cancelLogin" }
  | { type: "closePreview"; id: string }
  | { type: "beginCapture"; did: string }
  | { type: "cancelCapture"; id: string }
  | { type: "stopAll" };

export interface HostXiaomiCameraPort {
  send<T = unknown>(command: HostXiaomiAsyncCommand): Promise<T>;
  request<T = unknown>(command: HostXiaomiCommand): T;
}

export type HostMiotLoginCommand =
  | { type: "open"; authorization: string; redirect: string; language: string }
  | { type: "status" }
  | { type: "takeCallback" }
  | { type: "cancel" };

export interface HostMiotLoginPort {
  request<T = string>(command: HostMiotLoginCommand): T;
}

export interface HostFetchChannel {
  open(request: string, body?: Uint8Array): Promise<string>;
  read(): Promise<Uint8Array | null | undefined>;
  cancel(): void;
}

export type HostFetchFactory = () => HostFetchChannel;

export interface HostWebSocketPort {
  protocol: string;
  read(): Promise<{ kind: "text"; data: string } | { kind: "binary"; data: Uint8Array } | { kind: "close"; code: number; reason: string }>;
  write(...frame: [text: string, bytes: undefined] | [text: undefined, bytes: Uint8Array]): Promise<void>;
  close(code: number, reason: string): Promise<{ kind: "close"; code: number; reason: string }>;
}

export interface HostWebSocketHandshake {
  open(url: string, headers: string, protocols: string, systemTrust: boolean): Promise<HostWebSocketPort>;
  cancel(): void;
}

export type HostWebSocketFactory = () => HostWebSocketHandshake;

export interface NativeHostPorts {
  readonly compat?: NativeCompatHost;
  readonly fetch: HostFetchFactory;
  readonly websocket: HostWebSocketFactory;
  readonly audio?: HostAudioPort | null;
  readonly schedule?: HostSchedulePort | null;
  readonly motion?: HostMotionPort | null;
  readonly lanRoom?: HostLanRoomPort | null;
  readonly deviceCamera?: HostDeviceCameraPort | null;
  readonly xiaomiCamera?: HostXiaomiCameraPort | null;
  readonly miotLogin?: HostMiotLoginPort | null;
}
