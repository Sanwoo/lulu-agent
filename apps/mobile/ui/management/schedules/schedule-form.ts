import type { ScheduleRule, ScheduleTrigger } from "@lulu/runtime/schedule";
import { formatMessage } from "../../../shared/i18n/messages";

export type RuleDraft = {
  title: string; prompt: string; kind: "once" | "interval" | "daily" | "cron";
  timing: string; policy: ScheduleRule["executionPolicy"]; id?: string;
};
export type QuietDraft = { label: string; start: string; end: string; days: number[]; enabled: boolean; id?: string };

export function clock(minutes: number) {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

export function parseClock(value: string) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return undefined;
  return Number(match[1]) * 60 + Number(match[2]);
}

export function localMinute(date: Date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16).replace("T", " ");
}

export function defaultTimingFor(kind: RuleDraft["kind"], now = Date.now()): string {
  if (kind === "once") return localMinute(new Date(now + 15 * 60_000));
  if (kind === "interval") return "15";
  if (kind === "daily") return "08:00";
  return "0 8 * * *";
}

export function draftFor(rule?: ScheduleRule): RuleDraft {
  if (!rule) return { title: "", prompt: "", kind: "once", timing: defaultTimingFor("once"), policy: "check_only" };
  const { trigger } = rule;
  const daily = trigger.kind === "cron" ? /^(\d+) (\d+) \* \* \*$/.exec(trigger.expr) : null;
  const timing = trigger.kind === "once" ? localMinute(new Date(trigger.runAt)) : trigger.kind === "interval"
    ? String(trigger.everySeconds / 60) : daily ? clock(Number(daily[2]) * 60 + Number(daily[1])) : trigger.expr;
  return { id: rule.id, title: rule.title, prompt: rule.prompt, kind: daily ? "daily" : trigger.kind, timing, policy: rule.executionPolicy };
}

export function triggerFor(draft: RuleDraft): ScheduleTrigger {
  if (draft.kind === "once") {
    const timing = draft.timing.trim().replace("T", " ");
    const date = new Date(timing.replace(" ", "T"));
    if (!Number.isFinite(date.getTime()) || localMinute(date) !== timing) throw new Error(formatMessage("scheduleInvalidDateTime"));
    return { kind: "once", runAt: date.toISOString() };
  }
  if (draft.kind === "interval") {
    const everySeconds = Math.round(Number(draft.timing) * 60);
    if (!Number.isFinite(everySeconds) || everySeconds < 60) throw new Error(formatMessage("scheduleInvalidInterval"));
    return { kind: "interval", everySeconds };
  }
  if (draft.kind === "daily") {
    const minutes = parseClock(draft.timing);
    if (minutes === undefined) throw new Error(formatMessage("scheduleInvalidTimeHHMM"));
    return { kind: "cron", expr: `${minutes % 60} ${Math.floor(minutes / 60)} * * *` };
  }
  return { kind: "cron", expr: draft.timing.trim() };
}

export interface RuleFormMode {
  showAdvanced: boolean;
  kinds: RuleDraft["kind"][];
  showPolicy: boolean;
  lockedOpen: boolean;
}

/** 普通用户默认只看到一次 / 每天 / 固定间隔；Cron 与授权执行策略收进高级区。 */
export function ruleFormMode(input: { advanced: boolean; draft: Pick<RuleDraft, "kind" | "policy">; policyLocked: boolean }): RuleFormMode {
  const lockedOpen = input.draft.kind === "cron" || input.draft.policy === "authorized_action" || input.policyLocked;
  const showAdvanced = input.advanced || lockedOpen;
  return {
    showAdvanced,
    kinds: showAdvanced ? ["once", "daily", "interval", "cron"] : ["once", "daily", "interval"],
    showPolicy: showAdvanced,
    lockedOpen,
  };
}

export const INTERVAL_PRESET_MINUTES = [5, 15, 30, 60] as const;
export const DAILY_TIME_PRESETS = ["08:00", "12:00", "20:00"] as const;
