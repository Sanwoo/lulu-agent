import type { NativeSchedulePort } from "@lulu/runtime/schedule";
import { buildPermissionResult, mapRawNativeEvent, type NativeScheduleExactAlarmStatus, type RawScheduleNativeEvent } from "../../business/schedule/native-adapter.js";
import type { HostScheduleCommand, HostSchedulePort } from "../native-ports.js";

export function platformSchedule(nativePort?: HostSchedulePort | null) {
  if (!nativePort) return null;
  const native = nativePort;
  async function call<T>(command: HostScheduleCommand): Promise<T> {
    return await native.request<T>(command);
  }
  async function readStatus() {
    const [notification, alarm] = await Promise.all([
      call<string>({ type: "permissionStatus" }),
      call<NativeScheduleExactAlarmStatus>({ type: "exactAlarmStatus" }),
    ]);
    return { notification, alarm };
  }
  const port: NativeSchedulePort = {
    async permissionStatus() {
      const { notification, alarm } = await readStatus();
      return buildPermissionResult(notification, alarm);
    },
    async requestPermission() {
      const notification = await native.requestPermission();
      return buildPermissionResult(notification, await call<NativeScheduleExactAlarmStatus>({ type: "exactAlarmStatus" }));
    },
    syncUpcomingAlarms: alarms => call<void>({ type: "syncUpcomingAlarms", alarms }),
    cancelAlarm: ruleId => call<void>({ type: "cancelAlarm", ruleId }),
    syncQuietHours: snapshot => call<void>({ type: "syncQuietHours", snapshot }),
    postNotification: payload => call<void>({ type: "postNotification", payload }),
    setAndroidKeepAlive: input => call<void>({
      type: "setAndroidKeepAlive",
      active: input.active,
      hasRunningCheck: input.hasRunningCheck,
      nextTriggerAtMs: input.nextTriggerAtMs,
    }),
    beginIosBackgroundGrace: async label => (await call<string>({ type: "beginIosBackgroundGrace", label })) || null,
    endIosBackgroundGrace: handle => call<void>({ type: "endIosBackgroundGrace", handle }),
    async drainEvents() {
      const events = await call<RawScheduleNativeEvent[]>({ type: "drainEvents" });
      // 原生事件可能来自旧版本或已移除能力；解码失败的事件跳过，不能阻塞整批投递。
      return events.flatMap(event => { const decoded = mapRawNativeEvent(event); return decoded ? [decoded] : []; });
    },
    openExactAlarmSettings: () => call<void>({ type: "openExactAlarmSettings" }),
  };
  return { port, readStatus, setForeground: (active: boolean) => call<void>({ type: "setForeground", active }) };
}
