import { randomUUID } from "node:crypto";
import type { UserActionRef } from "@lulu/contracts";
import type { NativeSchedulePort } from "@lulu/runtime/schedule";
import type { MobileRuntime } from "../../business/application.js";
import type { ScheduleControl, ScheduleView } from "../../shared/protocol/index.js";
import { platformSchedule } from "../adapters/schedule-native.js";
import type { HostSchedulePort } from "../native-ports.js";

export async function openScheduleController(runtime: MobileRuntime, publish: (view: ScheduleView) => void, report: (stage: string, error: unknown) => void, nativePort?: HostSchedulePort | null) {
  const native = platformSchedule(nativePort);
  const port = native?.port;
  let closed = false;
  let status: Pick<ScheduleView, "notification" | "alarm"> = { notification: "unavailable", alarm: null };
  if (port) {
    let installing = true;
    // attach 期间丢弃原生事件，避免旧队列在业务引擎完成挂载前被提前消费。
    const observedPort: NativeSchedulePort = { ...port, drainEvents: () => installing ? [] : port.drainEvents(),
      setAndroidKeepAlive: input => port.setAndroidKeepAlive({ ...input, active: !closed && input.active }),
    };
    try {
      await runtime.schedule.attachNative(observedPort, { foregroundActive: false });
    } catch (error) {
      report("schedule.attach", error);
    } finally {
      installing = false;
    }
  }
  let focus: ScheduleView["focus"];
  let polling = false;
  let nativePhase = Promise.resolve();
  const arrival = new Map<string, number>();
  const interactionKey = (taskId: string, interactionId: string) => JSON.stringify([taskId, interactionId]);
  for (const event of runtime.schedule.pendingInteractions()) arrival.set(interactionKey(event.taskId, event.interaction.id), Date.now());
  function snapshot(): ScheduleView {
    const schedule = runtime.schedule.snapshotSync();
    const interactions = runtime.schedule.pendingInteractions().map(event => ({ ...event,
      // 保留首次到达时间，使重发快照时交互列表顺序保持稳定。
      arrivedAt: arrival.get(interactionKey(event.taskId, event.interaction.id)) ?? Date.now(),
    })).sort((a, b) => a.arrivedAt - b.arrivedAt || a.taskId.localeCompare(b.taskId) || a.interaction.id.localeCompare(b.interaction.id));
    return { ...schedule, ...status, focus, github: runtime.github.status(), interactions };
  }
  function changed() { if (!closed) publish(snapshot()); }
  async function refreshNativeStatus() {
    if (!native || closed) return;
    try { status = await native.readStatus(); }
    catch (error) { if (!closed) report("schedule.native.status", error); }
    changed();
  }
  const unsubscribeActivity = runtime.schedule.subscribeActivity(changed);
  const unsubscribeInteractions = runtime.schedule.subscribeInteractions(event => {
    if (event.type === "requested") {
      const key = interactionKey(event.taskId, event.interaction.id);
      if (!arrival.has(key)) arrival.set(key, Date.now());
    } else arrival.delete(interactionKey(event.taskId, event.interactionId));
    changed();
  });
  async function drain() {
    // 原生队列只允许单消费者；轮询重入时直接跳过本轮。
    if (closed || polling || !port) return;
    polling = true;
    let events: Awaited<ReturnType<typeof port.drainEvents>>;
    try {
      events = await port.drainEvents();
    } catch (error) {
      if (!closed) report("schedule.native.drain", error);
      return;
    } finally { polling = false; }
    if (!events.length || closed) return;
    for (const event of events) {
      if (event.kind === "alarm_fired" && event.notificationFailure) report("schedule.notification", event.notificationFailure);
    }
    const tap = events.findLast(event => event.kind === "notification_tapped");
    // 只聚焦仍然存在的规则；已删除规则的通知点击不会生成悬空焦点。
    if (tap?.kind === "notification_tapped" && runtime.schedule.listRules().some(rule => rule.id === tap.ruleId)) {
      focus = { id: tap.ruleId, event: randomUUID() };
      changed();
    }
    // A run may stop for user approval. Continue draining the OS queue so the
    // expiration event for that same run can still reach the schedule engine.
    void runtime.schedule.handleNativeEvents(events).then(changed, error => {
      if (!closed) report("schedule.native.events", error);
    });
  }
  const timer = native ? setInterval(() => { void drain(); }, 1_000) : undefined;
  return {
    snapshot,
    async setForeground(active: boolean) {
      // 原生前后台通知按调用顺序串行发送，避免快速切换时乱序到达原生侧。
      const platform = nativePhase.then(() => native?.setForeground(active));
      nativePhase = platform.catch(() => {});
      const business = runtime.schedule.setForegroundActive(active);
      if (active) { void drain(); void refreshNativeStatus(); }
      await Promise.all([platform, business]);
    },
    clearFocus(event: string) {
      // 事件 token 防止旧通知把用户刚清除的焦点重新设回来。
      if (focus?.event === event) focus = undefined;
    },
    async control(input: ScheduleControl, action: UserActionRef) {
      const schedule = runtime.schedule;
      try {
        switch (input.type) {
          case "create": return schedule.createRule(input.rule, action).rule;
          case "update": return schedule.updateRule(input.id, input.patch, action);
          case "enable": return schedule.setRuleEnabled(input.id, input.enabled, action);
          case "cancel": return await schedule.cancelRule(input.id, action);
          case "delete": return await schedule.deleteRule(input.id, action);
          case "run": return await schedule.runRuleNow(input.id, action);
          case "settings": return schedule.updateSettings(input.patch, action);
          case "quiet.add": return schedule.addQuietHoursWindow(input.window, action);
          case "quiet.update": return schedule.updateQuietHoursWindow(input.id, input.patch, action);
          case "quiet.remove": return schedule.removeQuietHoursWindow(input.id, action);
          case "quiet.toggle": return schedule.setQuietHoursEnabled(input.enabled, action);
          case "permission": {
            const permission = await schedule.requestPermission(action);
            await refreshNativeStatus();
            return permission;
          }
          case "exactAlarm": return await schedule.openExactAlarmSettings();
          case "github.save": return runtime.github.save(input.value, action);
          case "github.clear": return runtime.github.clear(action);
          case "github.verify": return await runtime.github.verify(action);
        }
      } finally {
        changed();
      }
    },
    close() {
      closed = true;
      // 关闭时先停止轮询和订阅；Android 保活由 stopNative 单独释放。
      if (timer !== undefined) clearInterval(timer);
      unsubscribeActivity();
      unsubscribeInteractions();
    },
    stopNative: () => port?.setAndroidKeepAlive({ active: false, hasRunningCheck: false, nextTriggerAtMs: null }),
  };
}

export type ScheduleController = Awaited<ReturnType<typeof openScheduleController>>;
