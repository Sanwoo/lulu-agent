import type { RuntimeDatabase } from "./sqlite-codec.js";

/** 建表与索引；只依赖最小数据库接口，Node 与 QuickJS 共用。 */
export function ensureRuntimeSchema(db: RuntimeDatabase): void {
    // WAL 允许读写并行，FULL 保证移动端异常退出后已确认的调度状态仍可恢复。
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS runtime_tasks (id TEXT PRIMARY KEY, snapshot TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS runtime_observations (span_id TEXT PRIMARY KEY, trace_id TEXT NOT NULL, started_at INTEGER NOT NULL, snapshot TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS runtime_observations_trace ON runtime_observations(trace_id, started_at);

      CREATE TABLE IF NOT EXISTS schedule_rules (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        prompt TEXT NOT NULL,
        origin TEXT NOT NULL,
        dedupe_key TEXT,
        trigger_kind TEXT NOT NULL,
        trigger_json TEXT NOT NULL,
        execution_policy TEXT NOT NULL,
        enabled INTEGER NOT NULL,
        state TEXT NOT NULL,
        active_run_id TEXT,
        next_run_at TEXT,
        last_run_at TEXT,
        last_run_id TEXT,
        source_session_id TEXT,
        source_task_id TEXT,
        root_rule_id TEXT NOT NULL,
        follow_up_count INTEGER NOT NULL DEFAULT 0,
        max_follow_ups INTEGER NOT NULL DEFAULT 3,
        misfire_grace_seconds INTEGER NOT NULL,
        expires_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS schedule_rules_state_next
        ON schedule_rules(state, next_run_at);
      CREATE UNIQUE INDEX IF NOT EXISTS schedule_rules_active_dedupe
        ON schedule_rules(origin, execution_policy, dedupe_key)
        WHERE state = 'active' AND dedupe_key IS NOT NULL;

      CREATE TABLE IF NOT EXISTS schedule_runs (
        id TEXT PRIMARY KEY,
        rule_id TEXT NOT NULL,
        rule_title TEXT NOT NULL,
        task_id TEXT,
        session_id TEXT,
        trigger_reason TEXT NOT NULL,
        scheduled_for TEXT NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        status TEXT NOT NULL,
        side_effect_dispatched INTEGER NOT NULL DEFAULT 0,
        report_source TEXT,
        importance TEXT,
        summary TEXT,
        error TEXT,
        tool_failures TEXT,
        follow_up_rule_id TEXT
      );
      CREATE INDEX IF NOT EXISTS schedule_runs_rule_started
        ON schedule_runs(rule_id, started_at DESC);

      CREATE TABLE IF NOT EXISTS schedule_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        settings_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );`);
    // Open observations belong to the previous runtime, which is no longer running.
    const interrupted = '$.attributes."langfuse.observation.metadata.interrupted"';
    db.prepare(`
      UPDATE runtime_observations
      SET snapshot = json_set(snapshot, ?, json('true'))
      WHERE json_type(snapshot, '$.endedAt') IS NULL
        AND json_type(snapshot, ?) IS NOT 'true'
    `).run(interrupted, interrupted);
}
