import { nextCronOccurrence } from "../schedule/cron.js";
import {
  type ScheduleFailure,
  type ScheduleRuleState,
} from "../schedule/types.js";
import { decodeScheduleRule, type RuntimeDatabase } from "./sqlite-codec.js";

const RECOVERY_ERROR: ScheduleFailure = {
  stage: "schedule.recover",
  code: "ERR_SCHEDULE_RESULT_UNCONFIRMED",
  reason: "App exited before the scheduled run persisted its outcome",
};

/** 上一次进程退出时仍处于 running 的规则没有可信结果，启动时统一收敛。 */
export function recoverInterruptedSchedules(
  db: RuntimeDatabase,
  now: Date,
  inTransaction: <T>(fn: () => T) => T,
): void {
    // 上次进程退出时仍处于 running 的规则没有可信结果：一次性规则和已派发副作用的
    // 授权动作转为 unconfirmed，可重复的只读规则则按原 trigger 重新排期。
    const recoveryNow = now;
    const nowIso = recoveryNow.toISOString();
    const errorJson = JSON.stringify(RECOVERY_ERROR);

    inTransaction(() => {
      const leftoverRunRows = db
        .prepare("SELECT * FROM schedule_runs WHERE status IN ('running', 'awaiting_user')")
        .all();
      const recoveredRuleSideEffect = new Map<string, boolean>();
      const updateRunStmt = db.prepare(
        "UPDATE schedule_runs SET status = 'result_unconfirmed', finished_at = ?, error = ? WHERE id = ?",
      );

      for (const row of leftoverRunRows) {
        const runId = String(row.id);
        const ruleId = String(row.rule_id);
        const sideEffect = Number(row.side_effect_dispatched ?? 0) !== 0;
        updateRunStmt.run(nowIso, errorJson, runId);
        recoveredRuleSideEffect.set(
          ruleId,
          (recoveredRuleSideEffect.get(ruleId) ?? false) || sideEffect,
        );
      }

      const affectedRuleRows = db
        .prepare("SELECT * FROM schedule_rules WHERE state = 'running' OR active_run_id IS NOT NULL")
        .all();
      const seenRuleIds = new Set<string>();
      const allRuleRows: Record<string, unknown>[] = [...affectedRuleRows];
      for (const row of affectedRuleRows) {
        seenRuleIds.add(String(row.id));
      }
      for (const ruleId of recoveredRuleSideEffect.keys()) {
        if (seenRuleIds.has(ruleId)) continue;
        const row = db.prepare("SELECT * FROM schedule_rules WHERE id = ?").get(ruleId);
        if (row) {
          seenRuleIds.add(ruleId);
          allRuleRows.push(row);
        }
      }

      const updateRuleStmt = db.prepare(
        "UPDATE schedule_rules SET state = ?, active_run_id = NULL, next_run_at = ?, updated_at = ? WHERE id = ?",
      );

      for (const row of allRuleRows) {
        const rule = decodeScheduleRule(row);
        const hadSideEffect = recoveredRuleSideEffect.get(rule.id) ?? false;
        let nextState: ScheduleRuleState;
        let nextRunAt: string | null = null;

        if (
          rule.trigger.kind === "once" ||
          (rule.executionPolicy === "authorized_action" && hadSideEffect)
        ) {
          nextState = "unconfirmed";
          nextRunAt = null;
        } else {
          if (rule.trigger.kind === "interval") {
            nextRunAt = new Date(
              recoveryNow.getTime() + rule.trigger.everySeconds * 1000,
            ).toISOString();
          } else {
            try {
              nextRunAt = nextCronOccurrence(rule.trigger.expr, recoveryNow).toISOString();
            } catch {
              nextState = "unconfirmed";
              nextRunAt = null;
              updateRuleStmt.run(nextState, nextRunAt, nowIso, rule.id);
              continue;
            }
          }
          const expiresAtMs = rule.expiresAt ? Date.parse(rule.expiresAt) : NaN;
          if (
            Number.isFinite(expiresAtMs) &&
            Date.parse(nextRunAt) > expiresAtMs
          ) {
            nextState = "expired";
            nextRunAt = null;
          } else {
            nextState = rule.enabled ? "active" : "paused";
          }
        }

        updateRuleStmt.run(nextState, nextRunAt, nowIso, rule.id);
      }
    });
  }
