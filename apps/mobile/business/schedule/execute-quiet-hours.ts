import {
  ScheduleError,
  type QuietHoursWindow,
} from "@lulu/runtime/schedule";
import {
  normalizeArgs,
  parseDaysOfWeek,
  parseMinuteOfDay,
  parseOptionalBool,
  strOpt,
} from "./tool-args.js";
import type { ScheduleToolEngine } from "./tool-types.js";

const VALID_QUIET_ACTIONS = new Set([
  "list",
  "add",
  "update",
  "remove",
  "set_enabled",
]);

export function executeManageQuietHours(
  engine: ScheduleToolEngine,
  input: Record<string, unknown>,
): Record<string, unknown> {
  const rawArgs = normalizeArgs(input);
  const action = strOpt(rawArgs.action) ?? "";
  if (!VALID_QUIET_ACTIONS.has(action)) {
    throw new ScheduleError({
      stage: "schedule.quiet_hours.validate",
      code: "ERR_INVALID_ARGUMENT",
      reason: `Unsupported manage_quiet_hours action "${action}"`,
    });
  }

  if (action === "list") {
    return {
      settings: engine.getSettings(),
      isQuietNow: engine.isQuietHoursNow(),
    };
  }

  if (action === "set_enabled") {
    const enabled = parseOptionalBool(rawArgs.enabled);
    if (enabled === undefined) {
      throw new ScheduleError({
        stage: "schedule.quiet_hours.set_enabled",
        code: "ERR_INVALID_ARGUMENT",
        reason: "enabled (true/false) is required for set_enabled",
      });
    }
    const settings = engine.setQuietHoursEnabled(enabled);
    return { settings, isQuietNow: engine.isQuietHoursNow() };
  }

  if (action === "add") {
    const startMinute = parseMinuteOfDay(
      rawArgs.startMinute,
      rawArgs.startTime,
      "start",
    );
    const endMinute = parseMinuteOfDay(
      rawArgs.endMinute,
      rawArgs.endTime,
      "end",
    );
    if (startMinute === undefined || endMinute === undefined) {
      throw new ScheduleError({
        stage: "schedule.quiet_hours.validate",
        code: "ERR_INVALID_ARGUMENT",
        reason: "Both startTime/startMinute and endTime/endMinute are required",
      });
    }
    if (startMinute === endMinute) {
      throw new ScheduleError({
        stage: "schedule.quiet_hours.validate",
        code: "ERR_INVALID_ARGUMENT",
        reason: "Start and end times cannot be identical",
      });
    }
    const windowId = strOpt(rawArgs.windowId ?? rawArgs.id);
    const label = strOpt(rawArgs.label);
    const daysOfWeek = parseDaysOfWeek(rawArgs.daysOfWeek);
    const enabled = parseOptionalBool(rawArgs.enabled) ?? true;
    const enableGlobal = parseOptionalBool(
      rawArgs.enableQuietHours,
    );

    let settings = engine.addQuietHoursWindow({
      ...(windowId ? { id: windowId } : {}),
      ...(label ? { label } : {}),
      startMinute,
      endMinute,
      ...(daysOfWeek && daysOfWeek.length > 0 ? { daysOfWeek } : {}),
      enabled,
    });
    // 新增首个启用窗口时自动打开全局勿扰；调用方显式传 false 才能保持全局关闭。
    if (enabled && !settings.quietHoursEnabled && enableGlobal !== false) {
      settings = engine.setQuietHoursEnabled(true);
    }
    return { settings, isQuietNow: engine.isQuietHoursNow() };
  }

  const windowId = strOpt(rawArgs.windowId ?? rawArgs.id);
  if (!windowId) {
    throw new ScheduleError({
      stage: `schedule.quiet_hours.${action}`,
      code: "ERR_INVALID_ARGUMENT",
      reason: `windowId is required for action "${action}"`,
    });
  }

  if (action === "remove") {
    const settings = engine.removeQuietHoursWindow(windowId);
    return { settings, isQuietNow: engine.isQuietHoursNow() };
  }

  const startMinute = parseMinuteOfDay(
    rawArgs.startMinute,
    rawArgs.startTime,
    "start",
  );
  const endMinute = parseMinuteOfDay(
    rawArgs.endMinute,
    rawArgs.endTime,
    "end",
  );
  const label = strOpt(rawArgs.label);
  const daysOfWeek = parseDaysOfWeek(rawArgs.daysOfWeek);
  const enabled = parseOptionalBool(rawArgs.enabled);

  const patch: Partial<Omit<QuietHoursWindow, "id">> = {
    ...(label !== undefined ? { label } : {}),
    ...(startMinute !== undefined ? { startMinute } : {}),
    ...(endMinute !== undefined ? { endMinute } : {}),
    ...(daysOfWeek !== undefined ? { daysOfWeek } : {}),
    ...(enabled !== undefined ? { enabled } : {}),
  };
  const settings = engine.updateQuietHoursWindow(windowId, patch);
  return { settings, isQuietNow: engine.isQuietHoursNow() };
}
