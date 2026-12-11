import {
  ScheduleError,
  type CreateScheduleRuleInput,
  type ScheduleExecutionPolicy,
  type ScheduleOrigin,
  type ScheduleRuleState,
  type UpdateScheduleRuleInput,
} from "@lulu/runtime/schedule";
import type {
  ScheduleExecutionContext,
  ScheduleToolEngine,
} from "./tool-types.js";
import {
  normalizeArgs,
  parseOptionalBool,
  parseOptionalNumber,
  parseTriggerFromArgs,
  strOpt,
} from "./tool-args.js";

const VALID_SCHEDULE_ACTIONS = new Set([
  "create",
  "list",
  "update",
  "cancel",
  "run_now",
]);
const VALID_RULE_STATES = new Set<ScheduleRuleState>([
  "active",
  "running",
  "paused",
  "completed",
  "expired",
  "cancelled",
  "unconfirmed",
]);

export async function executeManageSchedule(
  engine: ScheduleToolEngine,
  input: Record<string, unknown>,
  context: ScheduleExecutionContext = {},
): Promise<Record<string, unknown>> {
  const rawArgs = normalizeArgs(input);
  const action = strOpt(rawArgs.action) ?? "";
  if (!VALID_SCHEDULE_ACTIONS.has(action)) {
    throw new ScheduleError({
      stage: "schedule.validate",
      code: "ERR_INVALID_ARGUMENT",
      reason: `Unsupported manage_schedule action "${action}"`,
    });
  }

  if (context.checkOnly && action !== "list") {
    throw new ScheduleError({
      stage: "schedule.policy",
      code: "ERR_SCHEDULE_CHECK_ONLY_TOOL_DENIED",
      reason: `manage_schedule action "${action}" is denied under check_only schedule policy; only "list" is permitted`,
    });
  }

  const now = context.now ?? (() => new Date());

  if (action === "list") {
    const stateRaw = strOpt(rawArgs.state);
    if (stateRaw && !VALID_RULE_STATES.has(stateRaw as ScheduleRuleState)) {
      throw new ScheduleError({
        stage: "schedule.list",
        code: "ERR_INVALID_ARGUMENT",
        reason: `Unsupported rule state filter "${stateRaw}"`,
      });
    }
    const originRaw = strOpt(rawArgs.origin);
    if (originRaw && originRaw !== "user" && originRaw !== "agent_inferred") {
      throw new ScheduleError({
        stage: "schedule.list",
        code: "ERR_INVALID_ARGUMENT",
        reason: `Unsupported origin filter "${originRaw}"`,
      });
    }
    const rules = engine.listRules({
      ...(stateRaw ? { state: stateRaw as ScheduleRuleState } : {}),
      ...(originRaw ? { origin: originRaw as ScheduleOrigin } : {}),
    });
    return { count: rules.length, rules };
  }

  if (action === "create") {
    const title = strOpt(rawArgs.title) ?? "";
    const prompt = strOpt(rawArgs.prompt) ?? "";
    if (!title || !prompt) {
      throw new ScheduleError({
        stage: "schedule.create",
        code: "ERR_INVALID_RULE",
        reason: "Both title and prompt are required to create a schedule rule",
      });
    }
    const originRaw = strOpt(rawArgs.origin);
    const origin: ScheduleOrigin =
      originRaw === "agent_inferred" ? "agent_inferred" : "user";
    const policyRaw = strOpt(rawArgs.executionPolicy);
    if (policyRaw && policyRaw !== "check_only" && policyRaw !== "authorized_action") {
      throw new ScheduleError({
        stage: "schedule.create",
        code: "ERR_INVALID_ARGUMENT",
        reason: `Unsupported executionPolicy "${policyRaw}"`,
      });
    }
    const executionPolicy: ScheduleExecutionPolicy =
      policyRaw === "authorized_action" ? "authorized_action" : "check_only";
    const trigger = parseTriggerFromArgs(rawArgs, now, true)!;
    const dedupeKey = strOpt(rawArgs.dedupeKey);
    const enabled = parseOptionalBool(rawArgs.enabled);
    const misfireGraceSeconds = parseOptionalNumber(
      rawArgs.misfireGraceSeconds,
    );
    const maxFollowUps = parseOptionalNumber(
      rawArgs.maxFollowUps,
    );
    const expiresAt = strOpt(rawArgs.expiresAt);

    const input: CreateScheduleRuleInput = {
      title,
      prompt,
      origin,
      executionPolicy,
      trigger,
      ...(dedupeKey ? { dedupeKey } : {}),
      ...(enabled !== undefined ? { enabled } : {}),
      ...(misfireGraceSeconds !== undefined && Number.isFinite(misfireGraceSeconds)
        ? { misfireGraceSeconds: Math.round(misfireGraceSeconds) }
        : {}),
      ...(maxFollowUps !== undefined && Number.isFinite(maxFollowUps)
        ? { maxFollowUps: Math.round(maxFollowUps) }
        : {}),
      ...(expiresAt ? { expiresAt } : {}),
      ...(context.sourceSessionId ? { sourceSessionId: context.sourceSessionId } : {}),
      ...(context.sourceTaskId ? { sourceTaskId: context.sourceTaskId } : {}),
    };
    const { rule, merged } = engine.createRule(input);
    // 只在规则真正写入后标记本轮已管理调度，失败的调用仍允许 post-turn observer 兜底。
    context.onMutated?.();
    return { created: true, merged, rule };
  }

  const ruleId = strOpt(rawArgs.ruleId);
  if (!ruleId) {
    throw new ScheduleError({
      stage: `schedule.${action}`,
      code: "ERR_INVALID_ARGUMENT",
      reason: `ruleId is required for action "${action}"`,
    });
  }

  if (action === "update") {
    const patch: UpdateScheduleRuleInput = {};
    const title = strOpt(rawArgs.title);
    const prompt = strOpt(rawArgs.prompt);
    const trigger = parseTriggerFromArgs(rawArgs, now, false);
    const policyRaw = strOpt(rawArgs.executionPolicy);
    const enabled = parseOptionalBool(rawArgs.enabled);
    const dedupeKeyRaw = rawArgs.dedupeKey;
    const expiresAtRaw = rawArgs.expiresAt;
    const misfireGraceSeconds = parseOptionalNumber(
      rawArgs.misfireGraceSeconds,
    );
    const maxFollowUps = parseOptionalNumber(
      rawArgs.maxFollowUps,
    );

    if (title !== undefined) patch.title = title;
    if (prompt !== undefined) patch.prompt = prompt;
    if (trigger !== undefined) patch.trigger = trigger;
    if (policyRaw !== undefined) {
      if (policyRaw !== "check_only" && policyRaw !== "authorized_action") {
        throw new ScheduleError({
          stage: "schedule.update",
          code: "ERR_INVALID_ARGUMENT",
          reason: `Unsupported executionPolicy "${policyRaw}"`,
        });
      }
      patch.executionPolicy = policyRaw;
    }
    if (enabled !== undefined) patch.enabled = enabled;
    if (dedupeKeyRaw === null) patch.dedupeKey = null;
    else if (typeof dedupeKeyRaw === "string") {
      patch.dedupeKey = dedupeKeyRaw.trim() || null;
    }
    if (expiresAtRaw === null) patch.expiresAt = null;
    else if (typeof expiresAtRaw === "string") {
      patch.expiresAt = expiresAtRaw.trim() || null;
    }
    if (misfireGraceSeconds !== undefined && Number.isFinite(misfireGraceSeconds)) {
      patch.misfireGraceSeconds = Math.round(misfireGraceSeconds);
    }
    if (maxFollowUps !== undefined && Number.isFinite(maxFollowUps)) {
      patch.maxFollowUps = Math.round(maxFollowUps);
    }

    const rule = engine.updateRule(ruleId, patch);
    context.onMutated?.();
    return { updated: true, rule };
  }

  if (action === "cancel") {
    const rule = await engine.cancelRule(ruleId);
    context.onMutated?.();
    return { cancelled: true, rule };
  }

  const run = await engine.runNow(ruleId);
  return { run };
}
