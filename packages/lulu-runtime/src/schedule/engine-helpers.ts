import {
  AgentExecutionError,
  type AgentToolFailureEvidence,
} from "../agent/executor.js";
import { int, obj, oneOf, opt, str, union } from "@earendil-works/pi-schema";
import { nextCronOccurrence, parseCron } from "./cron.js";
import {
  ScheduleError,
  type ScheduleFailure,
  type ScheduleRule,
  type ScheduleToolFailure,
  type ScheduleTrigger,
} from "./types.js";

/** 定时引擎的纯函数辅助：触发器归一化、时间计算、报告参数与失败提取。 */
export const LOOKAHEAD_CAP_MS = 60_000;
export const MAX_SYNC_ALARMS = 32;
export const ANDROID_SHORT_WINDOW_MS = 30 * 60_000;
export const DEFAULT_ONCE_MISFIRE_GRACE_SECONDS = 86_400;
export const DEFAULT_RECURRING_MISFIRE_GRACE_SECONDS = 3_600;
export const DEFAULT_INFERRED_EXPIRES_MS = 86_400_000;
export const DEFAULT_MAX_FOLLOW_UPS = 3;
export const DEFAULT_FOLLOW_UP_DELAY_SECONDS = 300;
export const DEFAULT_MISFIRE_LAG_THRESHOLD_MS = 5_000;
export const DEFAULT_SKIPPED_RECONCILE_BACKOFF_MS = 2_000;
export const MAX_SUMMARY_CHARS = 400;

export const scheduleReportParams = obj({
  outcome: oneOf(["ok", "pending", "failed"], {
    description: "Final outcome of this scheduled run.",
  }),
  importance: oneOf(["silent", "notify"], {
    description: "Use 'silent' when intermediate pending checks succeed quietly; use 'notify' for finished outcomes, actionable findings, or errors.",
  }),
  summary: str({
    description: "Concise plain-text summary of what was checked and observed.",
  }),
  nextCheckDelaySeconds: opt(
    int({
      minimum: 1,
      description: "Seconds before scheduling the next automatic follow-up check when outcome is 'pending'.",
    }),
  ),
  nextPrompt: opt(
    str({
      description: "Optional updated instruction for the next follow-up check when outcome is 'pending'.",
    }),
  ),
  error: opt(
    obj({
      stage: opt(str({ description: "Failure stage identifier." })),
      code: opt(union([str(), int()], { description: "Underlying error code or HTTP status." })),
      reason: str({ description: "Specific failure explanation." }),
    }),
  ),
});

export function truncateSummary(text: string): string {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (cleaned.length <= MAX_SUMMARY_CHARS) return cleaned;
  return `${cleaned.slice(0, MAX_SUMMARY_CHARS - 1)}…`;
}

export function normalizeOptionalTimestamp(
  value: string | undefined,
  stage: string,
): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) {
    throw new ScheduleError({
      stage,
      code: "ERR_INVALID_TRIGGER",
      reason: `Invalid timestamp "${value}"`,
    });
  }
  return new Date(ms).toISOString();
}

export function isExpiredAt(expiresAt: string | undefined, refMs: number): boolean {
  if (!expiresAt) return false;
  const expMs = Date.parse(expiresAt);
  return Number.isFinite(expMs) && expMs <= refMs;
}

export function normalizeTrigger(trigger: ScheduleTrigger): ScheduleTrigger {
  if (trigger.kind === "once") {
    const ms = Date.parse(trigger.runAt);
    if (!Number.isFinite(ms)) {
      throw new ScheduleError({
        stage: "schedule.trigger.validate",
        code: "ERR_INVALID_TRIGGER",
        reason: `Invalid once runAt timestamp "${trigger.runAt}"`,
      });
    }
    return { kind: "once", runAt: new Date(ms).toISOString() };
  }
  if (trigger.kind === "interval") {
    if (!Number.isFinite(trigger.everySeconds) || trigger.everySeconds < 60) {
      throw new ScheduleError({
        stage: "schedule.trigger.validate",
        code: "ERR_INVALID_TRIGGER",
        reason: `Interval trigger everySeconds must be >= 60, got ${trigger.everySeconds}`,
      });
    }
    return { kind: "interval", everySeconds: Math.round(trigger.everySeconds) };
  }
  const parsed = parseCron(trigger.expr);
  return { kind: "cron", expr: parsed.expr };
}

export function computeInitialNextRunAt(trigger: ScheduleTrigger, now: Date): string {
  if (trigger.kind === "once") return trigger.runAt;
  if (trigger.kind === "interval") {
    return new Date(now.getTime() + trigger.everySeconds * 1000).toISOString();
  }
  return nextCronOccurrence(trigger.expr, now).toISOString();
}

export function computeNextRecurringRunAt(trigger: ScheduleTrigger, after: Date): string | null {
  if (trigger.kind === "once") return null;
  if (trigger.kind === "interval") {
    return new Date(after.getTime() + trigger.everySeconds * 1000).toISOString();
  }
  return nextCronOccurrence(trigger.expr, after).toISOString();
}

export function defaultGraceSeconds(trigger: ScheduleTrigger): number {
  return trigger.kind === "once"
    ? DEFAULT_ONCE_MISFIRE_GRACE_SECONDS
    : DEFAULT_RECURRING_MISFIRE_GRACE_SECONDS;
}

export function buildScheduledSystemSuffix(rule: ScheduleRule): string {
  const lines = [
    "[Scheduled Execution Context]",
    `Rule: ${rule.title} (id=${rule.id}, policy=${rule.executionPolicy}, origin=${rule.origin})`,
    `Follow-up progress: ${rule.chain.followUpCount}/${rule.chain.maxFollowUps}`,
  ];
  if (rule.sourceSessionId) {
    lines.push(
      `Originating conversation sessionId: ${rule.sourceSessionId}. Use the sessions tool (action="read", sessionId="${rule.sourceSessionId}") only if you need prior context.`,
    );
  }
  if (rule.executionPolicy === "check_only") {
    lines.push(
      "Execution policy is check_only: strictly read-only inspection is allowed. Use read_only_shell only for its allowlisted read commands (such as ls, cat, grep, find, ps, date, logcat); never attempt arbitrary shell, file writes, or mutating actions. If changes are needed, report outcome='ok' and importance='notify' so the user can decide.",
    );
  }
  lines.push(
    "You MUST conclude by calling the schedule_report tool with { outcome, importance, summary, nextCheckDelaySeconds?, nextPrompt?, error? }. If the monitored remote task is still pending, use outcome='pending', importance='silent', and specify nextCheckDelaySeconds.",
  );
  return lines.join("\n");
}

export function toScheduleToolFailures(
  failures: readonly AgentToolFailureEvidence[] | undefined,
): ScheduleToolFailure[] | undefined {
  if (!failures || failures.length === 0) return undefined;
  return failures.map(({ callId, toolName, stage, code, reason }) => ({
    callId,
    toolName,
    stage,
    ...(code !== undefined ? { code } : {}),
    reason,
  }));
}

export function extractFailureFromError(error: unknown): ScheduleFailure {
  if (error instanceof AgentExecutionError && error.failure) {
    return {
      stage: error.failure.stage,
      ...(error.failure.code !== undefined ? { code: error.failure.code } : {}),
      reason: error.failure.reason,
    };
  }
  if (error instanceof ScheduleError) {
    return {
      stage: error.stage,
      ...(error.code !== undefined ? { code: error.code } : {}),
      reason: error.reason,
    };
  }
  if (error && typeof error === "object") {
    const objErr = error as {
      stage?: unknown;
      code?: unknown;
      status?: unknown;
      statusCode?: unknown;
      message?: unknown;
    };
    const stage =
      typeof objErr.stage === "string" && objErr.stage ? objErr.stage : "schedule.execute";
    const code =
      typeof objErr.code === "string" || typeof objErr.code === "number"
        ? objErr.code
        : typeof objErr.status === "number"
          ? objErr.status
          : typeof objErr.statusCode === "number"
            ? objErr.statusCode
            : undefined;
    const reason =
      typeof objErr.message === "string" && objErr.message
        ? objErr.message
        : String(error);
    return { stage, ...(code !== undefined ? { code } : {}), reason };
  }
  return {
    stage: "schedule.execute",
    code: "ERR_SCHEDULE_RUN_FAILED",
    reason: String(error),
  };
}
