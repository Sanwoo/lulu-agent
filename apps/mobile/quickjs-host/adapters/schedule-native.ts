import type { NativeSchedulePort } from "@lulu/runtime/schedule";
import { buildPermissionResult, mapRawNativeEvent, type NativeScheduleExactAlarmStatus, type RawScheduleNativeEvent } from "../../business/schedule/native-adapter.js";

declare const __lulu_schedule: undefined | { request(raw: string): Promise<string>; requestPermission(): Promise<string> };

export function platformSchedule() {
  if (typeof __lulu_schedule === "undefined") return null;
  const native = __lulu_schedule;
  async function call<T>(type: string, fields?: Record<string, unknown>): Promise<T> {
    return JSON.parse(await native.request(JSON.stringify({ type, ...fields }))) as T;
  }
  async function readStatus() {
    const [notification, alarm] = await Promise.all([call<string>("permissionStatus"), call<NativeScheduleExactAlarmStatus>("exactAlarmStatus")]);
    return { notification, alarm };
  }
  const port: NativeSchedulePort = {
    async permissionStatus() {
      const { notification, alarm } = await readStatus();
      return buildPermissionResult(notification, alarm);
    },
    async requestPermission() {
      const notification = await native.requestPermission();
      return buildPermissionResult(notification, await call("exactAlarmStatus"));
    },
    syncUpcomingAlarms: alarms => call("syncUpcomingAlarms", { alarms: JSON.stringify(alarms) }),
    cancelAlarm: ruleId => call("cancelAlarm", { ruleId }),
    syncQuietHours: snapshot => call("syncQuietHours", { snapshot: JSON.stringify(snapshot) }),
    postNotification: payload => call("postNotification", { payload: JSON.stringify(payload) }),
    setAndroidKeepAlive: input => call("setAndroidKeepAlive", input),
    beginIosBackgroundGrace: async label => (await call<string>("beginIosBackgroundGrace", { label })) || null,
    endIosBackgroundGrace: handle => call("endIosBackgroundGrace", { handle }),
    async drainEvents() {
      const events = await call<RawScheduleNativeEvent[]>("drainEvents");
      // 原生事件可能来自旧版本或已移除能力；解码失败的事件跳过，不能阻塞整批投递。
      return events.flatMap(event => { const decoded = mapRawNativeEvent(event); return decoded ? [decoded] : []; });
    },
    openExactAlarmSettings: () => call("openExactAlarmSettings"),
  };
  return { port, readStatus, setForeground: (active: boolean) => call<void>("setForeground", { active }) };
}
