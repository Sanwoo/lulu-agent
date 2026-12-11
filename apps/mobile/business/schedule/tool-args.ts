import {
  ScheduleError,
  type ScheduleTrigger,
} from "@lulu/runtime/schedule";

/** 语音与 Pi 工具的入参归一化和字段时间/星期解析。 */
export function strOpt(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

export function parseOptionalNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const num = typeof value === "number" ? value : Number(String(value).trim());
  return Number.isFinite(num) ? num : NaN;
}

export function parseOptionalBool(value: unknown): boolean | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const lower = value.trim().toLowerCase();
    if (lower === "true" || lower === "1" || lower === "yes") return true;
    if (lower === "false" || lower === "0" || lower === "no") return false;
  }
  throw new ScheduleError({
    stage: "schedule.validate",
    code: "ERR_INVALID_ARGUMENT",
    reason: `Invalid boolean value: ${String(value)}`,
  });
}

export function parseMinuteOfDay(
  minuteRaw: unknown,
  timeRaw: unknown,
  fieldLabel: string,
): number | undefined {
  const num = parseOptionalNumber(minuteRaw);
  if (num !== undefined) {
    if (!Number.isInteger(num) || num < 0 || num > 1439) {
      throw new ScheduleError({
        stage: "schedule.quiet_hours.validate",
        code: "ERR_INVALID_ARGUMENT",
        reason: `${fieldLabel}Minute must be an integer in [0, 1439], got ${String(minuteRaw)}`,
      });
    }
    return num;
  }
  const timeStr = strOpt(timeRaw);
  if (timeStr !== undefined) {
    const match = timeStr.match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
    if (!match) {
      throw new ScheduleError({
        stage: "schedule.quiet_hours.validate",
        code: "ERR_INVALID_ARGUMENT",
        reason: `${fieldLabel}Time must use 24-hour HH:MM format (e.g. "23:00"), got "${timeStr}"`,
      });
    }
    return Number(match[1]) * 60 + Number(match[2]);
  }
  return undefined;
}

export function parseDaysOfWeek(raw: unknown): number[] | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const entries = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw
          .split(/[,\s]+/)
          .map((item) => item.trim())
          .filter(Boolean)
      : null;
  if (!entries) {
    throw new ScheduleError({
      stage: "schedule.quiet_hours.validate",
      code: "ERR_INVALID_ARGUMENT",
      reason: "daysOfWeek must be an array or comma-separated list of weekday numbers 0..6",
    });
  }
  if (entries.length === 0) return [];
  const seen = new Set<number>();
  const normalized: number[] = [];
  for (const item of entries) {
    const num = Number(item);
    if (!Number.isInteger(num) || num < 0 || num > 7) {
      throw new ScheduleError({
        stage: "schedule.quiet_hours.validate",
        code: "ERR_INVALID_ARGUMENT",
        reason: `Weekday "${String(item)}" must be an integer in 0..7`,
      });
    }
    // 同时接受 0..6 和 1..7 两套习惯；7 归一成周日，去重后保持输入顺序。
    const day = num === 7 ? 0 : num;
    if (!seen.has(day)) {
      seen.add(day);
      normalized.push(day);
    }
  }
  return normalized;
}

/** 语音工具 schema 用 snake_case，Pi 工具用 camelCase：入口一次归一化，解析层只认 camelCase。 */
export function normalizeArgs(raw: Record<string, unknown>): Record<string, unknown> {
  const normalized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    const camel = key.replace(/_([a-z])/g, (_, char: string) => char.toUpperCase());
    if (camel === key) continue;
    normalized[camel] = camel === "trigger" && value && typeof value === "object" && !Array.isArray(value)
      ? normalizeArgs(value as Record<string, unknown>)
      : value;
  }
  for (const [key, value] of Object.entries(raw)) {
    if (key.replace(/_([a-z])/g, (_, char: string) => char.toUpperCase()) !== key) continue;
    normalized[key] = key === "trigger" && value && typeof value === "object" && !Array.isArray(value)
      ? normalizeArgs(value as Record<string, unknown>)
      : value;
  }
  return normalized;
}

export function parseTriggerFromArgs(
  args: Record<string, unknown>,
  now: () => Date,
  required: boolean,
): ScheduleTrigger | undefined {
  const rawTrigger =
    args.trigger && typeof args.trigger === "object"
      ? (args.trigger as Record<string, unknown>)
      : undefined;

  const explicitKind = strOpt(
    rawTrigger?.kind ?? args.triggerKind,
  );
  const delaySeconds = parseOptionalNumber(
    rawTrigger?.delaySeconds ?? args.delaySeconds,
  );
  const runAt = strOpt(rawTrigger?.runAt ?? args.runAt);
  const everySeconds = parseOptionalNumber(
    rawTrigger?.everySeconds ?? args.everySeconds,
  );
  const cronExpr = strOpt(
    rawTrigger?.expr ??
      rawTrigger?.cronExpr ??
      args.cronExpr,
  );

  let kind = explicitKind;
  if (!kind) {
    const inferred: string[] = [];
    if (delaySeconds !== undefined || runAt !== undefined) inferred.push("once");
    if (everySeconds !== undefined) inferred.push("interval");
    if (cronExpr !== undefined) inferred.push("cron");
    if (inferred.length === 1) {
      kind = inferred[0];
    } else if (inferred.length > 1) {
      throw new ScheduleError({
        stage: "schedule.trigger.validate",
        code: "ERR_INVALID_TRIGGER",
        reason: "Ambiguous trigger fields; specify triggerKind explicitly",
      });
    }
  }

  if (!kind) {
    if (!required) return undefined;
    throw new ScheduleError({
      stage: "schedule.trigger.validate",
      code: "ERR_INVALID_TRIGGER",
      reason:
        "Trigger is required: supply triggerKind ('once' | 'interval' | 'cron') with delaySeconds/runAt, everySeconds, or cronExpr",
    });
  }

  if (kind === "once") {
    if (delaySeconds !== undefined) {
      if (!Number.isFinite(delaySeconds) || delaySeconds < 1) {
        throw new ScheduleError({
          stage: "schedule.trigger.validate",
          code: "ERR_INVALID_TRIGGER",
          reason: `delaySeconds must be >= 1, got ${String(args.delaySeconds)}`,
        });
      }
      return {
        kind: "once",
        runAt: new Date(now().getTime() + Math.round(delaySeconds) * 1000).toISOString(),
      };
    }
    if (!runAt) {
      throw new ScheduleError({
        stage: "schedule.trigger.validate",
        code: "ERR_INVALID_TRIGGER",
        reason: "Once trigger requires delaySeconds or runAt",
      });
    }
    return { kind: "once", runAt };
  }

  if (kind === "interval") {
    if (everySeconds === undefined || !Number.isFinite(everySeconds)) {
      throw new ScheduleError({
        stage: "schedule.trigger.validate",
        code: "ERR_INVALID_TRIGGER",
        reason: "Interval trigger requires numeric everySeconds (>= 60)",
      });
    }
    return { kind: "interval", everySeconds };
  }

  if (kind === "cron") {
    if (!cronExpr) {
      throw new ScheduleError({
        stage: "schedule.trigger.validate",
        code: "ERR_INVALID_TRIGGER",
        reason: "Cron trigger requires cronExpr",
      });
    }
    return { kind: "cron", expr: cronExpr };
  }

  throw new ScheduleError({
    stage: "schedule.trigger.validate",
    code: "ERR_INVALID_TRIGGER",
    reason: `Unsupported triggerKind "${kind}"`,
  });
}

/** Shared validation & execution for Pi and Voice `manage_schedule` tools. */
