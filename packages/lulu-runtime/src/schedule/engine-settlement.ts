import {
  AgentExecutionError,
  type AgentRunResult,
} from "../agent/executor.js";
import type { SqliteRuntimeStore } from "../storage/sqlite.js";
import {
  DEFAULT_FOLLOW_UP_DELAY_SECONDS,
  computeNextRecurringRunAt,
  extractFailureFromError,
  toScheduleToolFailures,
  truncateSummary,
} from "./engine-helpers.js";
import type { ScheduleEngineExecutor } from "./engine.js";
import type {
  ScheduleFailure,
  ScheduleImportance,
  ScheduleReportInput,
  ScheduleRule,
  ScheduleRuleState,
  ScheduleRunRecord,
} from "./types.js";

export interface SettleRunInput {
  rule: ScheduleRule;
  preClaimState: ScheduleRuleState;
  initialRun: ScheduleRunRecord;
  settledAt: Date;
  execResult?: AgentRunResult;
  execError?: unknown;
  capturedReport?: ScheduleReportInput;
  executor: ScheduleEngineExecutor;
}

export interface SettleRunResult {
  settledRun: ScheduleRunRecord;
  settledRule: ScheduleRule;
}

interface SettleRunDeps {
  createFollowUpRule(
    parentRule: ScheduleRule,
    prompt: string,
    runAt: Date,
    now: Date,
    maxActiveInferredRules: number,
  ): string;
}

/** 两阶段结算：执行结果、工具失败与结构化报告的优先级只在事务内解释一次。 */
export function settleRunInTransaction(
  store: SqliteRuntimeStore,
  input: SettleRunInput,
  deps: SettleRunDeps,
): SettleRunResult {

    const settledAtIso = input.settledAt.toISOString();

    return store.inTransaction(() => {
      const freshRule = store.getScheduleRule(input.rule.id) ?? input.rule;
      const freshRun = store.getScheduleRun(input.initialRun.id) ?? input.initialRun;
      const settings = store.getScheduleSettings();

      const rawToolFailures =
        input.execResult?.toolFailures ??
        (input.execError instanceof AgentExecutionError
          ? input.execError.toolFailures
          : undefined) ??
        input.executor.getTask?.(input.initialRun.taskId!)?.toolFailures;
      const toolFailures = toScheduleToolFailures(rawToolFailures);

      // Admission lane/capacity rejection before task execution starts preserves pre-claim rule state.
      // lane/容量拒绝发生在任务启动前，必须释放 claim 并恢复原规则状态；这不是一次失败的定时检查。
      if (
        input.execError instanceof AgentExecutionError &&
        input.execError.stage === "agent.admission" &&
        (input.execError.code === "ERR_AGENT_LANE_BUSY" ||
          input.execError.code === "ERR_AGENT_CAPACITY_REACHED")
      ) {
        const failure = extractFailureFromError(input.execError);
        const skippedRun: ScheduleRunRecord = {
          ...freshRun,
          finishedAt: settledAtIso,
          status: "skipped",
          error: failure,
          summary: failure.reason,
        };
        const restoredState: ScheduleRuleState =
          freshRule.state === "cancelled"
            ? "cancelled"
            : input.preClaimState === "active" && !freshRule.enabled
              ? "paused"
              : input.preClaimState;
        const restoredRule: ScheduleRule = {
          ...freshRule,
          activeRunId: undefined,
          state: restoredState,
          updatedAt: settledAtIso,
        };
        store.updateScheduleRun(skippedRun);
        store.updateScheduleRule(restoredRule);
        return { settledRun: skippedRun, settledRule: restoredRule };
      }

      const unrecoveredFailures = (rawToolFailures ?? []).filter((item) => {
        if (item.recovered) return false;
        // If check_only policy blocked an out-of-bounds call and the agent adapted
        // and completed via schedule_report, keep the failure evidence without failing the check.
        if (
          item.code === "ERR_SCHEDULE_CHECK_ONLY_TOOL_DENIED" &&
          input.capturedReport !== undefined
        ) {
          return false;
        }
        return true;
      });

      let status: ScheduleRunRecord["status"];
      let importance: ScheduleImportance;
      let summary: string | undefined;
      let error: ScheduleFailure | undefined;
      let reportSource: ScheduleRunRecord["reportSource"];
      let followUpRuleId: string | undefined;

      // 结算优先级固定：执行异常 > 未恢复工具失败 > 结构化 report > 文本兜底，低优先级不能美化高优先级失败。
      if (input.execError !== undefined) {
        // Tier 1: Executor threw an exception.
        const failure = extractFailureFromError(input.execError);
        status =
          failure.code === "ERR_AGENT_STOP_UNCONFIRMED"
            ? "result_unconfirmed"
            : "failed";
        importance = "notify";
        error = failure;
        summary = truncateSummary(failure.reason);
      } else if (unrecoveredFailures.length > 0) {
        // Tier 2: Unrecovered tool failure overrides any optimistic model report/text.
        const lastFailure = unrecoveredFailures[unrecoveredFailures.length - 1]!;
        status = "failed";
        importance = "notify";
        error = {
          stage: lastFailure.stage,
          ...(lastFailure.code !== undefined ? { code: lastFailure.code } : {}),
          reason: lastFailure.reason,
        };
        summary = truncateSummary(lastFailure.reason);
        if (input.capturedReport) reportSource = "schedule_report";
      } else if (input.capturedReport !== undefined) {
        // Tier 3: Structured schedule_report with no unrecovered tool failures.
        const report = input.capturedReport;
        reportSource = "schedule_report";
        summary = truncateSummary(report.summary);

        if (report.outcome === "failed") {
          status = "failed";
          importance = "notify";
          error = {
            stage: report.error?.stage || "schedule.report",
            ...(report.error?.code !== undefined ? { code: report.error.code } : {}),
            reason: report.error?.reason || report.summary,
          };
        } else if (report.outcome === "pending") {
          status = "succeeded";
          // pending 只有在链次数、规则状态和全局开关都允许时才生成下一次规则；否则升级为 notify。
          const canFollowUp =
            freshRule.chain.followUpCount < freshRule.chain.maxFollowUps &&
            freshRule.enabled &&
            freshRule.state !== "cancelled" &&
            settings.autoFollowUpEnabled;

          if (canFollowUp) {
            const delaySeconds = Math.max(
              1,
              report.nextCheckDelaySeconds ?? DEFAULT_FOLLOW_UP_DELAY_SECONDS,
            );
            followUpRuleId = deps.createFollowUpRule(
              freshRule,
              report.nextPrompt?.trim() || freshRule.prompt,
              new Date(input.settledAt.getTime() + delaySeconds * 1000),
              input.settledAt,
              settings.maxActiveInferredRules,
            );
            importance = report.importance;
          } else {
            // Hard follow-up limit (or disabled auto follow-up) upgrades importance to notify.
            importance = "notify";
          }
        } else {
          status = "succeeded";
          importance = report.importance;
        }
      } else {
        // Tier 4: Missing schedule_report fallback.
        status = "succeeded";
        reportSource = "fallback_answer";
        importance = "notify";
        summary = truncateSummary(input.execResult?.answer ?? "");
      }

      const settledRun: ScheduleRunRecord = {
        ...freshRun,
        finishedAt: settledAtIso,
        status,
        ...(reportSource ? { reportSource } : {}),
        importance,
        ...(summary !== undefined ? { summary } : {}),
        ...(error ? { error } : {}),
        ...(toolFailures ? { toolFailures } : {}),
        ...(followUpRuleId ? { followUpRuleId } : {}),
      };
      store.updateScheduleRun(settledRun);

      let nextState: ScheduleRuleState;
      let nextRunAt: string | null;

      if (freshRule.state === "cancelled") {
        nextState = "cancelled";
        nextRunAt = null;
      } else if (
        status === "result_unconfirmed" &&
        (freshRule.trigger.kind === "once" ||
          (freshRule.executionPolicy === "authorized_action" &&
            freshRun.sideEffectDispatched))
      ) {
        // 一次性任务或已下发副作用的授权任务无法确认 runtime 是否退出，停在 unconfirmed 等待人工处置。
        nextState = "unconfirmed";
        nextRunAt = null;
      } else if (freshRule.trigger.kind === "once") {
        nextState = freshRule.enabled ? "completed" : "paused";
        nextRunAt = null;
      } else if (!freshRule.enabled) {
        nextState = "paused";
        nextRunAt = computeNextRecurringRunAt(freshRule.trigger, input.settledAt);
      } else {
        nextRunAt = computeNextRecurringRunAt(freshRule.trigger, input.settledAt);
        const expiresAtMs = freshRule.expiresAt ? Date.parse(freshRule.expiresAt) : NaN;
        if (
          nextRunAt &&
          Number.isFinite(expiresAtMs) &&
          Date.parse(nextRunAt) > expiresAtMs
        ) {
          nextState = "expired";
          nextRunAt = null;
        } else {
          nextState = "active";
        }
      }

      const settledRule: ScheduleRule = {
        ...freshRule,
        activeRunId: undefined,
        state: nextState,
        nextRunAt,
        lastRunAt: settledAtIso,
        lastRunId: settledRun.id,
        updatedAt: settledAtIso,
      };
      store.updateScheduleRule(settledRule);

      return { settledRun, settledRule };
    });
}
