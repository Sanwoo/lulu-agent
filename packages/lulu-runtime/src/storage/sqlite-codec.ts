import type { AgentTask } from "../agent/executor.js";
import type {
  ScheduleExecutionPolicy,
  ScheduleFailure,
  ScheduleOrigin,
  ScheduleRule,
  ScheduleRuleState,
  ScheduleRunRecord,
  ScheduleRunStatus,
  ScheduleToolFailure,
  ScheduleTrigger,
} from "../schedule/types.js";

export type Value = string | number | null;
/** Node 与 QuickJS 都支持的 SQLite 最小接口子集。 */
export interface RuntimeDatabase {
  exec(sql: string): unknown;
  prepare(sql: string): {
    run(...values: Value[]): unknown;
    get(...values: Value[]): Record<string, unknown> | undefined;
    all(...values: Value[]): Record<string, unknown>[];
  };
  close(): void;
}

const MAX_SNAPSHOT_BYTES = 2 * 1024 * 1024;

/** 行数据与运行时对象之间的编解码；所有 SQLite 行形状只在这里解释。 */
export function decodeTask(row: Record<string, unknown>): AgentTask {
  const task = JSON.parse(String(row.snapshot)) as AgentTask;
  if (task.id !== row.id) throw new Error("Task snapshot identity mismatch");
  return task;
}

export function encode(value: unknown): string {
  const json = JSON.stringify(value);
  if (new TextEncoder().encode(json).byteLength > MAX_SNAPSHOT_BYTES)
    throw new Error("Runtime snapshot capacity exceeded");
  return json;
}

export function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function decodeScheduleRule(row: Record<string, unknown>): ScheduleRule {
  const trigger = JSON.parse(String(row.trigger_json)) as ScheduleTrigger;
  return {
    id: String(row.id),
    title: String(row.title),
    prompt: String(row.prompt),
    origin: String(row.origin) as ScheduleOrigin,
    ...(optionalString(row.dedupe_key) ? { dedupeKey: String(row.dedupe_key) } : {}),
    trigger,
    executionPolicy: String(row.execution_policy) as ScheduleExecutionPolicy,
    enabled: Number(row.enabled) !== 0,
    state: String(row.state) as ScheduleRuleState,
    ...(optionalString(row.active_run_id) ? { activeRunId: String(row.active_run_id) } : {}),
    nextRunAt: typeof row.next_run_at === "string" ? row.next_run_at : null,
    ...(optionalString(row.last_run_at) ? { lastRunAt: String(row.last_run_at) } : {}),
    ...(optionalString(row.last_run_id) ? { lastRunId: String(row.last_run_id) } : {}),
    ...(optionalString(row.source_session_id)
      ? { sourceSessionId: String(row.source_session_id) }
      : {}),
    ...(optionalString(row.source_task_id) ? { sourceTaskId: String(row.source_task_id) } : {}),
    chain: {
      rootRuleId: String(row.root_rule_id),
      followUpCount: Number(row.follow_up_count ?? 0),
      maxFollowUps: Number(row.max_follow_ups ?? 3),
    },
    misfireGraceSeconds: Number(row.misfire_grace_seconds),
    ...(optionalString(row.expires_at) ? { expiresAt: String(row.expires_at) } : {}),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function decodeScheduleRun(row: Record<string, unknown>): ScheduleRunRecord {
  return {
    id: String(row.id),
    ruleId: String(row.rule_id),
    ruleTitle: String(row.rule_title),
    ...(optionalString(row.task_id) ? { taskId: String(row.task_id) } : {}),
    ...(optionalString(row.session_id) ? { sessionId: String(row.session_id) } : {}),
    triggerReason: String(row.trigger_reason) as ScheduleRunRecord["triggerReason"],
    scheduledFor: String(row.scheduled_for),
    startedAt: String(row.started_at),
    ...(optionalString(row.finished_at) ? { finishedAt: String(row.finished_at) } : {}),
    status: String(row.status) as ScheduleRunStatus,
    sideEffectDispatched: Number(row.side_effect_dispatched ?? 0) !== 0,
    ...(optionalString(row.report_source)
      ? { reportSource: String(row.report_source) as ScheduleRunRecord["reportSource"] }
      : {}),
    ...(optionalString(row.importance)
      ? { importance: String(row.importance) as ScheduleRunRecord["importance"] }
      : {}),
    ...(typeof row.summary === "string" ? { summary: row.summary } : {}),
    ...(typeof row.error === "string" && row.error
      ? { error: JSON.parse(row.error) as ScheduleFailure }
      : {}),
    ...(typeof row.tool_failures === "string" && row.tool_failures
      ? { toolFailures: JSON.parse(row.tool_failures) as ScheduleToolFailure[] }
      : {}),
    ...(optionalString(row.follow_up_rule_id)
      ? { followUpRuleId: String(row.follow_up_rule_id) }
      : {}),
  };
}

/** Owns the SQLite connection, task snapshots, and schedule persistence used by the mobile runtime. */
