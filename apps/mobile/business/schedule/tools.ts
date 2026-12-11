import type { AgentTool } from "@earendil-works/pi-agent-core";
import { arr, bool, int, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import {
  ScheduleError,
  type ScheduleFailure,
} from "@lulu/runtime/schedule";
import { piFailure, piSuccess, readToolError } from "../tool-result.js";
import { executeManageQuietHours } from "./execute-quiet-hours.js";
import { executeManageSchedule } from "./execute-schedule.js";
import type {
  ScheduleExecutionContext,
  ScheduleToolEngine,
  ScheduleToolsHost,
} from "./tool-types.js";

export type {
  ScheduleExecutionContext,
  ScheduleToolEngine,
  ScheduleToolsHost,
} from "./tool-types.js";

/** 语音与 UI 共用的执行器；保持原来的导出路径。 */
export { executeManageQuietHours } from "./execute-quiet-hours.js";
export { executeManageSchedule } from "./execute-schedule.js";

function toToolFailure(error: unknown, fallbackStage: string): ScheduleFailure {
  if (error instanceof ScheduleError) {
    return {
      stage: error.stage,
      ...(error.code !== undefined ? { code: error.code } : {}),
      reason: error.reason,
    };
  }
  if (!error || typeof error !== "object") {
    return { stage: fallbackStage, code: "ERR_SCHEDULE_TOOL_FAILED", reason: String(error) };
  }
  const fields = readToolError(error, fallbackStage);
  return {
    stage: fields.stage,
    ...(fields.code === undefined ? {} : { code: fields.code }),
    reason: fields.message,
  };
}

const manageScheduleParams = obj({
  action: oneOf(["create", "list", "update", "cancel", "run_now"]),
  ruleId: opt(str({ description: "Rule ID required for update, cancel, or run_now." })),
  title: opt(str({ description: "Short rule title (required for create)." })),
  prompt: opt(str({ description: "Self-contained prompt to execute when triggered (required for create)." })),
  origin: opt(oneOf(["user", "agent_inferred"], { description: "Use 'agent_inferred' for silent background follow-up checks, or 'user' for explicit user requests." })),
  executionPolicy: opt(oneOf(["check_only", "authorized_action"], { description: "'check_only' for strictly read-only checks; 'authorized_action' only for explicit user-authorized tasks." })),
  dedupeKey: opt(str({ description: "Optional deduplication key scoped to (origin, executionPolicy, dedupeKey)." })),
  triggerKind: opt(oneOf(["once", "interval", "cron"], { description: "Trigger kind for create or update." })),
  delaySeconds: opt(int({ minimum: 1, description: "Relative delay in seconds from now for triggerKind='once'." })),
  runAt: opt(str({ description: "ISO-8601 timestamp for triggerKind='once' when delaySeconds is omitted." })),
  everySeconds: opt(int({ minimum: 60, description: "Repeat interval in seconds (>= 60) for triggerKind='interval'." })),
  cronExpr: opt(str({ description: "Standard 5-field cron expression (minute hour dom month dow) for triggerKind='cron'." })),
  enabled: opt(bool({ description: "Enable or pause the rule." })),
  misfireGraceSeconds: opt(int({ minimum: 1, description: "Catch-up grace window in seconds." })),
  maxFollowUps: opt(int({ minimum: 0, description: "Maximum chained follow-up attempts." })),
  expiresAt: opt(str({ description: "Optional ISO-8601 expiration timestamp." })),
  state: opt(oneOf(["active", "running", "paused", "completed", "expired", "cancelled", "unconfirmed"], { description: "Optional state filter for action='list'." })),
});

const manageQuietHoursParams = obj({
  action: oneOf(["list", "add", "update", "remove", "set_enabled"]),
  windowId: opt(str({ description: "Quiet hours window ID required for update or remove." })),
  label: opt(str({ description: "Optional window label (e.g. '夜间勿扰')." })),
  startTime: opt(str({ description: "24-hour local HH:MM start time (e.g. '23:00')." })),
  endTime: opt(str({ description: "24-hour local HH:MM end time (e.g. '08:00'). Values earlier than startTime span midnight." })),
  startMinute: opt(int({ minimum: 0, maximum: 1439, description: "Minute of day [0..1439] alternative to startTime." })),
  endMinute: opt(int({ minimum: 0, maximum: 1439, description: "Minute of day [0..1439] alternative to endTime." })),
  daysOfWeek: opt(arr(int({ minimum: 0, maximum: 7 }), { description: "Optional weekday filter 0(Sun)..6(Sat)." })),
  enabled: opt(bool({ description: "Window enabled flag (for add/update) or global quietHoursEnabled toggle (for set_enabled)." })),
});

/** Creates `manage_schedule` and `manage_quiet_hours` Pi Agent tools bound to task provenance. */
export function createScheduleTools(host: ScheduleToolsHost): AgentTool<any>[] {
  return [
    {
      name: "manage_schedule",
      label: "管理定时规则",
      description:
        "Create, list, update, cancel, or run scheduled follow-up checks and recurring tasks. For silent follow-ups after submitting a PR or Codex Cloud task, use action='create', origin='agent_inferred', executionPolicy='check_only', a unique dedupeKey, and a self-contained prompt specifying repo/PR or taskId.",
      parameters: manageScheduleParams,
      executionMode: "sequential",
      execute: async (_callId, params) => {
        try {
          return piSuccess(
            await executeManageSchedule(
              host.engine,
              params as unknown as Record<string, unknown>,
              {
                sourceSessionId: host.sourceSessionId,
                sourceTaskId: host.sourceTaskId,
                checkOnly: host.checkOnly,
                now: host.now,
                onMutated: host.onMutated,
              },
            ),
          );
        } catch (error) {
          return piFailure(toToolFailure(error, "schedule.manage"));
        }
      },
    },
    ...(host.checkOnly
      ? []
      : [
          {
            name: "manage_quiet_hours",
            label: "管理勿扰时段",
            description:
              "List, add, update, remove, or globally toggle quiet-hours windows (supporting cross-midnight local ranges like 23:00 to 08:00).",
            parameters: manageQuietHoursParams,
            executionMode: "sequential" as const,
            execute: async (_callId: string, params: Record<string, unknown>) => {
              try {
                return piSuccess(executeManageQuietHours(host.engine, params));
              } catch (error) {
                return piFailure(toToolFailure(error, "schedule.quiet_hours"));
              }
            },
          },
        ]),
  ];
}
