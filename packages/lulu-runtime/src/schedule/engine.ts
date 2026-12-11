import { randomUUID } from "node:crypto";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { int, obj, oneOf, opt, str, union } from "@earendil-works/pi-schema";
import {
  AgentExecutionError,
  type AgentRunOptions,
  type AgentRunResult,
  type AgentStopResult,
  type AgentTask,
  type AgentToolFailureEvidence,
} from "../agent/executor.js";
import type { SqliteRuntimeStore } from "../storage/sqlite.js";
import type { LangfuseTracer } from "../telemetry/langfuse.js";
import { isWithinQuietHours } from "./cron.js";
import {
  ScheduleError,
  type NativePermissionStatusResult,
  type NativeQuietHoursSnapshot,
  type NativeScheduleEvent,
  type NativeSchedulePort,
  type NativeUpcomingAlarm,
  type QuietHoursWindow,
  type ScheduleExecutionPolicy,
  type ScheduleFailure,
  type ScheduleImportance,
  type ScheduleOrigin,
  type ScheduleReportInput,
  type ScheduleRule,
  type ScheduleRuleState,
  type ScheduleRunRecord,
  type ScheduleRunTriggerReason,
  type ScheduleSettings,
  type ScheduleToolFailure,
  type ScheduleTrigger,
} from "./types.js";

export interface ScheduleEngineExecutor {
  run(prompt: string, options?: AgentRunOptions): Promise<AgentRunResult>;
  cancel(taskId: string): Promise<AgentStopResult>;
  getTask?(id: string): AgentTask | undefined;
}

export interface ScheduleDeliveryContext {
  run: ScheduleRunRecord;
  rule: ScheduleRule;
  isQuietHours: boolean;
  foregroundActive: boolean;
}

export interface ScheduleActivityEvent {
  kind:
    | "rule_created"
    | "rule_updated"
    | "rule_deleted"
    | "run_started"
    | "run_settled"
    | "settings_updated";
  ruleId?: string;
  runId?: string;
}

export interface ScheduleSnapshot {
  rules: ScheduleRule[];
  recentRuns: ScheduleRunRecord[];
  settings: ScheduleSettings;
  isQuietNow: boolean;
  permissionStatus?: NativePermissionStatusResult;
}

export interface CreateScheduleRuleInput {
  title: string;
  prompt: string;
  origin?: ScheduleOrigin;
  dedupeKey?: string;
  trigger: ScheduleTrigger;
  executionPolicy?: ScheduleExecutionPolicy;
  enabled?: boolean;
  sourceSessionId?: string;
  sourceTaskId?: string;
  misfireGraceSeconds?: number;
  maxFollowUps?: number;
  followUpCount?: number;
  rootRuleId?: string;
  expiresAt?: string;
}

export interface UpdateScheduleRuleInput {
  title?: string;
  prompt?: string;
  trigger?: ScheduleTrigger;
  executionPolicy?: ScheduleExecutionPolicy;
  enabled?: boolean;
  dedupeKey?: string | null;
  misfireGraceSeconds?: number;
  maxFollowUps?: number;
  expiresAt?: string | null;
}

export interface ScheduleEngineOptions {
  store: SqliteRuntimeStore;
  getExecutor: () => ScheduleEngineExecutor | undefined;
  nativePort?: NativeSchedulePort;
  tracer?: LangfuseTracer;
  now?: () => Date;
  defaultLanguage?: () => "zh-CN" | "en-US";
  misfireLagThresholdMs?: number;
  skippedReconcileBackoffMs?: number;
  onRuleCreated?: (rule: ScheduleRule, merged: boolean) => void;
  onRunSettled?: (context: ScheduleDeliveryContext) => void | Promise<void>;
  onActivity?: (event: ScheduleActivityEvent) => void;
  scheduledRunExtraTools?: (rule: ScheduleRule, run: ScheduleRunRecord) => AgentTool<any>[];
}

import {
  type SettleRunInput,
  type SettleRunResult,
  settleRunInTransaction,
} from "./engine-settlement.js";
import {
  ANDROID_SHORT_WINDOW_MS,
  DEFAULT_FOLLOW_UP_DELAY_SECONDS,
  DEFAULT_INFERRED_EXPIRES_MS,
  DEFAULT_MAX_FOLLOW_UPS,
  DEFAULT_MISFIRE_LAG_THRESHOLD_MS,
  DEFAULT_ONCE_MISFIRE_GRACE_SECONDS,
  DEFAULT_SKIPPED_RECONCILE_BACKOFF_MS,
  LOOKAHEAD_CAP_MS,
  MAX_SYNC_ALARMS,
  buildScheduledSystemSuffix,
  computeInitialNextRunAt,
  computeNextRecurringRunAt,
  defaultGraceSeconds,
  extractFailureFromError,
  isExpiredAt,
  normalizeOptionalTimestamp,
  normalizeTrigger,
  scheduleReportParams,
  toScheduleToolFailures,
  truncateSummary,
} from "./engine-helpers.js";

/**
 * Cohesive deep-module facade owning schedule rules, two-phase SQLite atomic claims/settlement,
 * isolated run execution, lookahead timer management, quiet hours, and NativeSchedulePort syncing.
 */
export class ScheduleEngine {
  private readonly now: () => Date;
  private readonly misfireLagThresholdMs: number;
  private readonly skippedReconcileBackoffMs: number;
  private readonly activityListeners = new Set<(event: ScheduleActivityEvent) => void>();
  private nativePort?: NativeSchedulePort;
  private foregroundActive = true;
  private timer?: ReturnType<typeof setTimeout>;
  private skippedBackoffUntilMs = 0;
  private closed = false;
  // reconcile 单飞执行；并发调用只置位 pendingReconcile，在下一轮循环中合并处理。
  private reconcilingPromise?: Promise<ScheduleRunRecord[]>;
  private pendingReconcile = false;
  // 调度通道只有一个执行位；规则在 SQLite 中的 claim 仍是跨实例去重的最终权威。
  private activeRun?: {
    ruleId: string;
    runId: string;
    taskId: string;
    abortController: AbortController;
    promise: Promise<ScheduleRunRecord>;
  };
  // iOS 后台宽限同一时刻只对应一个 run；晚到的 handle 必须立刻归还，否则会延长错误运行。
  private iosGrace?: { runId: string; port: NativeSchedulePort; handle?: string; pending?: Promise<void> };

  constructor(private readonly options: ScheduleEngineOptions) {
    this.now = options.now ?? (() => new Date());
    this.misfireLagThresholdMs =
      options.misfireLagThresholdMs ?? DEFAULT_MISFIRE_LAG_THRESHOLD_MS;
    this.skippedReconcileBackoffMs =
      options.skippedReconcileBackoffMs ?? DEFAULT_SKIPPED_RECONCILE_BACKOFF_MS;
    this.nativePort = options.nativePort;
  }

  private get store(): SqliteRuntimeStore {
    return this.options.store;
  }

  subscribe(listener: (event: ScheduleActivityEvent) => void): () => void {
    this.activityListeners.add(listener);
    return () => {
      this.activityListeners.delete(listener);
    };
  }

  private emitActivity(event: ScheduleActivityEvent): void {
    try {
      this.options.onActivity?.(event);
    } catch {
      // optional callback
    }
    for (const listener of this.activityListeners) {
      try {
        listener(event);
      } catch {
        // isolate subscriber failures
      }
    }
  }

  getSettings(): ScheduleSettings {
    return this.store.getScheduleSettings();
  }

  updateSettings(patch: Partial<ScheduleSettings>): ScheduleSettings {
    const current = this.store.getScheduleSettings();
    const next: ScheduleSettings = {
      autoFollowUpEnabled: patch.autoFollowUpEnabled ?? current.autoFollowUpEnabled,
      maxActiveInferredRules:
        patch.maxActiveInferredRules ?? current.maxActiveInferredRules,
      quietHoursEnabled: patch.quietHoursEnabled ?? current.quietHoursEnabled,
      quietHours:
        patch.quietHours !== undefined
          ? structuredClone(patch.quietHours)
          : current.quietHours,
    };
    const saved = this.store.saveScheduleSettings(next);
    this.emitActivity({ kind: "settings_updated" });
    void this.syncNative();
    return saved;
  }

  addQuietHoursWindow(
    input: Omit<QuietHoursWindow, "id"> & { id?: string },
  ): ScheduleSettings {
    const current = this.getSettings();
    const window: QuietHoursWindow = {
      id: input.id ?? `qh_${randomUUID()}`,
      ...(input.label !== undefined ? { label: input.label } : {}),
      startMinute: input.startMinute,
      endMinute: input.endMinute,
      ...(input.daysOfWeek ? { daysOfWeek: [...input.daysOfWeek] } : {}),
      enabled: input.enabled,
    };
    const existingIdx = current.quietHours.findIndex((item) => item.id === window.id);
    const nextWindows =
      existingIdx >= 0
        ? current.quietHours.map((item, idx) => (idx === existingIdx ? window : item))
        : [...current.quietHours, window];
    return this.updateSettings({ quietHours: nextWindows });
  }

  updateQuietHoursWindow(
    id: string,
    patch: Partial<Omit<QuietHoursWindow, "id">>,
  ): ScheduleSettings {
    const current = this.getSettings();
    const idx = current.quietHours.findIndex((item) => item.id === id);
    if (idx < 0) {
      throw new ScheduleError({
        stage: "schedule.quiet_hours.update",
        code: "ERR_QUIET_HOURS_NOT_FOUND",
        reason: `Quiet hours window "${id}" was not found`,
      });
    }
    const nextWindows = current.quietHours.map((item) =>
      item.id === id
        ? {
            ...item,
            ...patch,
            id,
            ...(patch.daysOfWeek !== undefined ? { daysOfWeek: [...patch.daysOfWeek] } : {}),
          }
        : item,
    );
    return this.updateSettings({ quietHours: nextWindows });
  }

  removeQuietHoursWindow(id: string): ScheduleSettings {
    const current = this.getSettings();
    return this.updateSettings({
      quietHours: current.quietHours.filter((item) => item.id !== id),
    });
  }

  setQuietHoursEnabled(enabled: boolean): ScheduleSettings {
    return this.updateSettings({ quietHoursEnabled: enabled });
  }

  isQuietHoursNow(): boolean {
    return isWithinQuietHours(this.now(), this.getSettings());
  }

  listRules(filter?: { state?: ScheduleRuleState; origin?: ScheduleOrigin }): ScheduleRule[] {
    return this.store.listScheduleRules(filter);
  }

  getRule(id: string): ScheduleRule | undefined {
    return this.store.getScheduleRule(id);
  }

  listRuns(ruleId?: string, limit = 50): ScheduleRunRecord[] {
    return this.store.listScheduleRuns(ruleId, limit);
  }

  getRun(runId: string): ScheduleRunRecord | undefined {
    return this.store.getScheduleRun(runId);
  }

  snapshotSync(): Omit<ScheduleSnapshot, "permissionStatus"> {
    const settings = this.getSettings();
    return {
      rules: this.listRules(),
      recentRuns: this.listRuns(undefined, 50),
      settings,
      isQuietNow: isWithinQuietHours(this.now(), settings),
    };
  }

  async snapshot(): Promise<ScheduleSnapshot> {
    const base = this.snapshotSync();
    let permissionStatus: NativePermissionStatusResult | undefined;
    if (this.nativePort) {
      permissionStatus = await this.nativePort.permissionStatus();
    }
    return {
      ...base,
      ...(permissionStatus ? { permissionStatus } : {}),
    };
  }

  private evictExcessInferredRules(maxActive: number, now: Date): void {
    const nowMs = now.getTime();
    const nowIso = now.toISOString();
    const activeInferred = this.store
      .listScheduleRules({ state: "active", origin: "agent_inferred" })
      .sort((a, b) => {
        const expA = Date.parse(a.expiresAt ?? a.createdAt);
        const expB = Date.parse(b.expiresAt ?? b.createdAt);
        return expA - expB || Date.parse(a.createdAt) - Date.parse(b.createdAt);
      });

    const surviving: ScheduleRule[] = [];
    for (const candidate of activeInferred) {
      if (isExpiredAt(candidate.expiresAt, nowMs)) {
        this.store.updateScheduleRule({
          ...candidate,
          state: "expired",
          nextRunAt: null,
          updatedAt: nowIso,
        });
      } else {
        surviving.push(candidate);
      }
    }

    // 在插入新规则前腾出名额，所以用 >=；循环结束后存活数最多为 limit - 1，加上新规则恰好不超过上限。
    const limit = Math.max(1, maxActive);
    while (surviving.length >= limit) {
      const oldest = surviving.shift()!;
      this.store.updateScheduleRule({
        ...oldest,
        state: "expired",
        nextRunAt: null,
        updatedAt: nowIso,
      });
    }
  }

  createRule(input: CreateScheduleRuleInput): { rule: ScheduleRule; merged: boolean } {
    const title = input.title.trim();
    const prompt = input.prompt.trim();
    if (!title || !prompt) {
      throw new ScheduleError({
        stage: "schedule.create",
        code: "ERR_INVALID_RULE",
        reason: "Schedule rule title and prompt are required",
      });
    }

    const origin: ScheduleOrigin = input.origin ?? "user";
    // Security invariant: agent_inferred rules are unconditionally locked to check_only.
    const executionPolicy: ScheduleExecutionPolicy =
      origin === "agent_inferred" ? "check_only" : (input.executionPolicy ?? "check_only");
    const settings = this.store.getScheduleSettings();

    if (origin === "agent_inferred" && !settings.autoFollowUpEnabled) {
      throw new ScheduleError({
        stage: "schedule.create",
        code: "ERR_AUTO_FOLLOWUP_DISABLED",
        reason: "Auto follow-up rules are disabled in schedule settings",
      });
    }

    const now = this.now();
    const nowIso = now.toISOString();
    const trigger = normalizeTrigger(input.trigger);
    const enabled = input.enabled ?? true;
    const state: ScheduleRuleState = enabled ? "active" : "paused";
    const nextRunAt = computeInitialNextRunAt(trigger, now);
    const dedupeKey = input.dedupeKey?.trim() || undefined;
    const misfireGraceSeconds = input.misfireGraceSeconds ?? defaultGraceSeconds(trigger);
    const expiresAt =
      normalizeOptionalTimestamp(input.expiresAt, "schedule.create") ??
      (origin === "agent_inferred"
        ? new Date(now.getTime() + DEFAULT_INFERRED_EXPIRES_MS).toISOString()
        : undefined);

    const outcome = this.store.inTransaction(() => {
      if (dedupeKey && state === "active") {
        const existing = this.store.findActiveDedupeRule(
          origin,
          executionPolicy,
          dedupeKey,
        );
        if (existing) {
          // 活动规则命中 dedupeKey 时原地更新，不新增规则；调用方会收到 merged=true。
          const updated: ScheduleRule = {
            ...existing,
            title,
            prompt,
            trigger,
            nextRunAt,
            misfireGraceSeconds,
            ...(expiresAt !== undefined ? { expiresAt } : {}),
            ...(input.sourceSessionId !== undefined
              ? { sourceSessionId: input.sourceSessionId }
              : {}),
            ...(input.sourceTaskId !== undefined ? { sourceTaskId: input.sourceTaskId } : {}),
            updatedAt: nowIso,
          };
          this.store.updateScheduleRule(updated);
          return { rule: updated, merged: true };
        }
      }

      if (origin === "agent_inferred" && state === "active") {
        this.evictExcessInferredRules(settings.maxActiveInferredRules, now);
      }

      const id = `srule_${randomUUID()}`;
      const rule: ScheduleRule = {
        id,
        title,
        prompt,
        origin,
        ...(dedupeKey ? { dedupeKey } : {}),
        trigger,
        executionPolicy,
        enabled,
        state,
        nextRunAt,
        ...(input.sourceSessionId ? { sourceSessionId: input.sourceSessionId } : {}),
        ...(input.sourceTaskId ? { sourceTaskId: input.sourceTaskId } : {}),
        chain: {
          rootRuleId: input.rootRuleId ?? id,
          followUpCount: input.followUpCount ?? 0,
          maxFollowUps: input.maxFollowUps ?? DEFAULT_MAX_FOLLOW_UPS,
        },
        misfireGraceSeconds,
        ...(expiresAt ? { expiresAt } : {}),
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      this.store.insertScheduleRule(rule);
      return { rule, merged: false };
    });

    try {
      this.options.onRuleCreated?.(outcome.rule, outcome.merged);
    } catch {
      // optional callback
    }
    this.emitActivity({
      kind: outcome.merged ? "rule_updated" : "rule_created",
      ruleId: outcome.rule.id,
    });
    this.armNextTimer();
    void this.syncNative();
    return outcome;
  }

  updateRule(id: string, patch: UpdateScheduleRuleInput): ScheduleRule {
    const now = this.now();
    const nowIso = now.toISOString();

    const updated = this.store.inTransaction(() => {
      const current = this.store.getScheduleRule(id);
      if (!current) {
        throw new ScheduleError({
          stage: "schedule.update",
          code: "ERR_SCHEDULE_NOT_FOUND",
          reason: `Schedule rule "${id}" was not found`,
        });
      }
      // 运行中的规则禁止改 prompt/trigger；否则当前 run 的结算会写回一份已经失效的配置。
      if (current.state === "running") {
        throw new ScheduleError({
          stage: "schedule.update",
          code: "ERR_SCHEDULE_RULE_RUNNING",
          reason: `Schedule rule "${id}" is currently running and cannot be modified`,
        });
      }

      const trigger = patch.trigger ? normalizeTrigger(patch.trigger) : current.trigger;
      const executionPolicy: ScheduleExecutionPolicy =
        current.origin === "agent_inferred"
          ? "check_only"
          : (patch.executionPolicy ?? current.executionPolicy);
      const enabled = patch.enabled ?? current.enabled;
      const dedupeKey =
        patch.dedupeKey === null
          ? undefined
          : patch.dedupeKey !== undefined
            ? patch.dedupeKey.trim() || undefined
            : current.dedupeKey;
      const expiresAt =
        patch.expiresAt === null
          ? undefined
          : patch.expiresAt !== undefined
            ? normalizeOptionalTimestamp(patch.expiresAt, "schedule.update")
            : current.expiresAt;

      let nextState = current.state;
      let nextRunAt = current.nextRunAt;

      if (patch.trigger || patch.enabled !== undefined) {
        if (!enabled) {
          if (nextState === "active") nextState = "paused";
        } else if (nextState === "paused" || nextState === "active") {
          nextState = "active";
          nextRunAt = computeInitialNextRunAt(trigger, now);
        }
      }

      if (dedupeKey && nextState === "active") {
        const conflict = this.store.findActiveDedupeRule(
          current.origin,
          executionPolicy,
          dedupeKey,
        );
        if (conflict && conflict.id !== current.id) {
          throw new ScheduleError({
            stage: "schedule.update",
            code: "ERR_SCHEDULE_DEDUPE_CONFLICT",
            reason: `Another active rule "${conflict.id}" already owns dedupeKey "${dedupeKey}"`,
          });
        }
      }

      const next: ScheduleRule = {
        ...current,
        title: patch.title !== undefined ? patch.title.trim() || current.title : current.title,
        prompt: patch.prompt !== undefined ? patch.prompt.trim() || current.prompt : current.prompt,
        trigger,
        executionPolicy,
        enabled,
        state: nextState,
        nextRunAt,
        ...(dedupeKey ? { dedupeKey } : {}),
        ...(expiresAt ? { expiresAt } : {}),
        misfireGraceSeconds: patch.misfireGraceSeconds ?? current.misfireGraceSeconds,
        chain: {
          ...current.chain,
          maxFollowUps: patch.maxFollowUps ?? current.chain.maxFollowUps,
        },
        updatedAt: nowIso,
      };
      if (!dedupeKey) delete next.dedupeKey;
      if (!expiresAt) delete next.expiresAt;

      this.store.updateScheduleRule(next);
      return next;
    });

    this.emitActivity({ kind: "rule_updated", ruleId: updated.id });
    this.armNextTimer();
    void this.syncNative();
    return updated;
  }

  setRuleEnabled(id: string, enabled: boolean): ScheduleRule {
    const now = this.now();
    const nowIso = now.toISOString();

    const updated = this.store.inTransaction(() => {
      const current = this.store.getScheduleRule(id);
      if (!current) {
        throw new ScheduleError({
          stage: "schedule.toggle",
          code: "ERR_SCHEDULE_NOT_FOUND",
          reason: `Schedule rule "${id}" was not found`,
        });
      }

      let nextState = current.state;
      let nextRunAt = current.nextRunAt;

      if (!enabled) {
        if (current.state === "active") nextState = "paused";
      } else if (current.state === "paused") {
        if (current.dedupeKey) {
          const conflict = this.store.findActiveDedupeRule(
            current.origin,
            current.executionPolicy,
            current.dedupeKey,
          );
          if (conflict && conflict.id !== current.id) {
            throw new ScheduleError({
              stage: "schedule.toggle",
              code: "ERR_SCHEDULE_DEDUPE_CONFLICT",
              reason: `Another active rule "${conflict.id}" already owns dedupeKey "${current.dedupeKey}"`,
            });
          }
        }
        if (current.trigger.kind === "once") {
          // 一次性规则恢复时保留原始 fire time；只有过去时间才重新计算重复规则的下一次。
          nextRunAt = current.trigger.runAt;
        } else {
          const existingMs = current.nextRunAt ? Date.parse(current.nextRunAt) : NaN;
          nextRunAt =
            Number.isFinite(existingMs) && existingMs > now.getTime()
              ? current.nextRunAt
              : computeInitialNextRunAt(current.trigger, now);
        }
        nextState = "active";
      }

      const next: ScheduleRule = {
        ...current,
        enabled,
        state: nextState,
        nextRunAt,
        updatedAt: nowIso,
      };
      this.store.updateScheduleRule(next);
      return next;
    });

    this.emitActivity({ kind: "rule_updated", ruleId: updated.id });
    this.armNextTimer();
    void this.syncNative();
    return updated;
  }

  async cancelRule(id: string): Promise<ScheduleRule> {
    const nowIso = this.now().toISOString();
    let activeTaskIdToCancel: string | undefined;
    let activeRunPromise: Promise<ScheduleRunRecord> | undefined;

    let updated = this.store.inTransaction(() => {
      const current = this.store.getScheduleRule(id);
      if (!current) {
        throw new ScheduleError({
          stage: "schedule.cancel",
          code: "ERR_SCHEDULE_NOT_FOUND",
          reason: `Schedule rule "${id}" was not found`,
        });
      }
      if (this.activeRun?.ruleId === id) {
        activeTaskIdToCancel = this.activeRun.taskId;
        activeRunPromise = this.activeRun.promise;
        this.activeRun.abortController.abort(
          new ScheduleError({
            stage: "schedule.cancel",
            code: "ERR_AGENT_CANCELLED",
            reason: "Schedule rule cancelled",
          }),
        );
      }
      const next: ScheduleRule = {
        ...current,
        enabled: false,
        state: "cancelled",
        nextRunAt: null,
        updatedAt: nowIso,
      };
      this.store.updateScheduleRule(next);
      return next;
    });

    // 先把状态写成 cancelled 并 abort，再等待任务真正收口；最终重新读取，避免返回被结算覆盖前的旧快照。
    if (activeTaskIdToCancel) {
      await this.options.getExecutor()?.cancel(activeTaskIdToCancel).catch(() => {});
    }
    if (activeRunPromise) {
      await activeRunPromise.catch(() => {});
      updated = this.store.getScheduleRule(id) ?? updated;
    }
    await this.nativePort?.cancelAlarm(id);
    this.emitActivity({ kind: "rule_updated", ruleId: id });
    this.armNextTimer();
    void this.syncNative();
    return updated;
  }

  async deleteRule(id: string): Promise<boolean> {
    if (this.activeRun?.ruleId === id) {
      const taskId = this.activeRun.taskId;
      this.activeRun.abortController.abort(
        new ScheduleError({
          stage: "schedule.delete",
          code: "ERR_AGENT_CANCELLED",
          reason: "Schedule rule deleted",
        }),
      );
      await this.options.getExecutor()?.cancel(taskId).catch(() => {});
      await this.activeRun?.promise.catch(() => {});
    }
    const deleted = this.store.deleteScheduleRule(id);
    if (deleted) {
      await this.nativePort?.cancelAlarm(id);
      this.emitActivity({ kind: "rule_deleted", ruleId: id });
      this.armNextTimer();
      void this.syncNative();
    }
    return deleted;
  }

  async runNow(id: string): Promise<ScheduleRunRecord> {
    if (this.closed) {
      throw new ScheduleError({
        stage: "schedule.run_now",
        code: "ERR_SCHEDULE_CLOSED",
        reason: "ScheduleEngine is closed",
      });
    }
    const rule = this.store.getScheduleRule(id);
    if (!rule) {
      throw new ScheduleError({
        stage: "schedule.run_now",
        code: "ERR_SCHEDULE_NOT_FOUND",
        reason: `Schedule rule "${id}" was not found`,
      });
    }
    if (rule.state === "running" || rule.activeRunId) {
      throw new ScheduleError({
        stage: "schedule.run_now",
        code: "ERR_SCHEDULE_ALREADY_RUNNING",
        reason: `Schedule rule "${id}" already has an active run`,
      });
    }
    // runNow 仍走同一调度 lane；手动执行不能绕过与定时执行相同的并发隔离。
    if (this.activeRun) {
      throw new ScheduleError({
        stage: "schedule.run_now",
        code: "ERR_AGENT_LANE_BUSY",
        reason: "Schedule execution lane is currently busy",
      });
    }
    const executor = this.options.getExecutor();
    if (!executor) {
      throw new ScheduleError({
        stage: "schedule.run_now",
        code: "ERR_EXECUTOR_UNAVAILABLE",
        reason: "No agent executor is configured",
      });
    }
    const run = await this.claimAndExecute(rule, "manual_now", executor);
    if (!run) {
      throw new ScheduleError({
        stage: "schedule.run_now",
        code: "ERR_SCHEDULE_CLAIM_FAILED",
        reason: `Schedule rule "${id}" could not be claimed in state "${rule.state}"`,
      });
    }
    this.armNextTimer();
    await this.syncNative();
    return run;
  }

  reconcileDueRules(): Promise<ScheduleRunRecord[]> {
    if (this.closed) return Promise.resolve([]);
    // 已有 reconcile 在跑时不启动第二条扫描链，只记录“还有新工作”并复用当前 Promise。
    if (this.reconcilingPromise) {
      this.pendingReconcile = true;
      return this.reconcilingPromise;
    }

    let resolveRun!: (runs: ScheduleRunRecord[]) => void;
    let rejectRun!: (err: unknown) => void;
    const promise = new Promise<ScheduleRunRecord[]>((resolve, reject) => {
      resolveRun = resolve;
      rejectRun = reject;
    });
    this.reconcilingPromise = promise;

    void (async () => {
      const settledRuns: ScheduleRunRecord[] = [];
      let hadSkippedRun = false;
      try {
        if (this.timer) {
          clearTimeout(this.timer);
          this.timer = undefined;
        }
        do {
          this.pendingReconcile = false;
          this.processExpiredAndMissedRules();
          const executor = this.options.getExecutor();
          if (!executor) break;

          while (!this.closed && !this.activeRun) {
            const now = this.now();
            const nowIso = now.toISOString();
            const nextDue = this.findNextWithinGraceDueRule(now);
            if (!nextDue) break;

            const lagMs = now.getTime() - Date.parse(nextDue.nextRunAt!);
            const reason: ScheduleRunTriggerReason =
              lagMs > this.misfireLagThresholdMs ? "misfire_catchup" : "scheduled";
            const run = await this.claimAndExecute(nextDue, reason, executor);
            if (!run) {
              // Avoid spinning if claim was skipped due to concurrent mutation or busy lane.
              if (nowIso === this.now().toISOString()) break;
              continue;
            }
            settledRuns.push(run);
            if (run.status === "skipped") {
              // lane/容量拒绝不是规则失败；本轮停止并短暂退避，避免忙时紧密重试耗尽电量。
              hadSkippedRun = true;
              break;
            }
            hadSkippedRun = false;
            this.skippedBackoffUntilMs = 0;
          }
        } while (this.pendingReconcile && !hadSkippedRun && !this.closed);
        this.pendingReconcile = false;

        if (this.reconcilingPromise === promise) {
          this.reconcilingPromise = undefined;
        }
        if (hadSkippedRun) {
          this.skippedBackoffUntilMs =
            this.now().getTime() + this.skippedReconcileBackoffMs;
        }
        this.armNextTimer();
        await this.syncNative();
        resolveRun(settledRuns);
      } catch (error) {
        if (this.reconcilingPromise === promise) {
          this.reconcilingPromise = undefined;
        }
        this.armNextTimer();
        await this.syncNative().catch(() => {});
        rejectRun(error);
      }
    })();

    return promise;
  }

  private processExpiredAndMissedRules(): void {
    const now = this.now();
    const nowMs = now.getTime();
    const nowIso = now.toISOString();

    this.store.inTransaction(() => {
      const activeRules = this.store.listScheduleRules({ state: "active" });
      for (const rule of activeRules) {
        if (isExpiredAt(rule.expiresAt, nowMs)) {
          this.store.updateScheduleRule({
            ...rule,
            state: "expired",
            nextRunAt: null,
            updatedAt: nowIso,
          });
          continue;
        }
        if (!rule.enabled || !rule.nextRunAt) continue;
        const scheduledMs = Date.parse(rule.nextRunAt);
        if (scheduledMs > nowMs) continue;

        const lagMs = nowMs - scheduledMs;
        if (lagMs <= rule.misfireGraceSeconds * 1000) continue;

        // 超过 grace 的历史触发只记 missed，并把重复规则推进到下一次；不能在补跑时重新制造副作用。
        const missedRun: ScheduleRunRecord = {
          id: `srun_${randomUUID()}`,
          ruleId: rule.id,
          ruleTitle: rule.title,
          triggerReason: "scheduled",
          scheduledFor: rule.nextRunAt,
          startedAt: nowIso,
          finishedAt: nowIso,
          status: "missed",
          sideEffectDispatched: false,
          error: {
            stage: "schedule.misfire",
            code: "ERR_SCHEDULE_MISSED",
            reason: `Scheduled run at ${rule.nextRunAt} exceeded misfire grace window (${rule.misfireGraceSeconds}s)`,
          },
        };
        this.store.insertScheduleRun(missedRun);

        let nextState: ScheduleRuleState = rule.state;
        let nextRunAt = computeNextRecurringRunAt(rule.trigger, now);
        const expiresAtMs = rule.expiresAt ? Date.parse(rule.expiresAt) : NaN;
        if (
          nextRunAt === null ||
          (Number.isFinite(expiresAtMs) && Date.parse(nextRunAt) > expiresAtMs)
        ) {
          nextState = "expired";
          nextRunAt = null;
        }
        this.store.updateScheduleRule({
          ...rule,
          state: nextState,
          nextRunAt,
          lastRunAt: nowIso,
          lastRunId: missedRun.id,
          updatedAt: nowIso,
        });
      }
    });
  }

  private findNextWithinGraceDueRule(now: Date): ScheduleRule | undefined {
    const nowMs = now.getTime();
    const active = this.store.listScheduleRules({ state: "active" });
    for (const rule of active) {
      if (!rule.enabled || !rule.nextRunAt || rule.activeRunId) continue;
      const scheduledMs = Date.parse(rule.nextRunAt);
      if (scheduledMs <= nowMs && nowMs - scheduledMs <= rule.misfireGraceSeconds * 1000) {
        return rule;
      }
    }
    return undefined;
  }

  private async claimAndExecute(
    rule: ScheduleRule,
    triggerReason: ScheduleRunTriggerReason,
    executor: ScheduleEngineExecutor,
  ): Promise<ScheduleRunRecord | undefined> {
    const now = this.now();
    const nowIso = now.toISOString();
    const runId = `srun_${randomUUID()}`;
    const taskId = `stask_${randomUUID()}`;
    const sessionId = `sched_${randomUUID()}`;

    const initialRun: ScheduleRunRecord = {
      id: runId,
      ruleId: rule.id,
      ruleTitle: rule.title,
      taskId,
      sessionId,
      triggerReason,
      scheduledFor: rule.nextRunAt ?? nowIso,
      startedAt: nowIso,
      status: "running",
      sideEffectDispatched: false,
    };

    const allowedStates: readonly ScheduleRuleState[] =
      triggerReason === "manual_now"
        ? ["active", "paused", "unconfirmed"]
        : ["active"];

    const claimed = this.store.claimScheduleRuleForRun({
      ruleId: rule.id,
      run: initialRun,
      allowedStates,
      maxScheduledFor: triggerReason === "manual_now" ? undefined : nowIso,
      nowIso,
    });
    if (!claimed) return undefined;

    const claimedRule = this.store.getScheduleRule(rule.id) ?? rule;
    const preClaimState = rule.state;
    const abortController = new AbortController();
    this.emitActivity({ kind: "run_started", ruleId: rule.id, runId });

    const runPromise = this.executeAndSettle(
      claimedRule,
      preClaimState,
      initialRun,
      executor,
      abortController.signal,
    );
    this.activeRun = {
      ruleId: rule.id,
      runId,
      taskId,
      abortController,
      promise: runPromise,
    };

    try {
      // 只有后台执行才申请 iOS 短时宽限；前台由系统正常维持进程。
      if (!this.foregroundActive) await this.beginIosGrace().catch(() => {});
      void this.syncNative().catch(() => {});
      return await runPromise;
    } finally {
      if (this.activeRun?.runId === runId) {
        this.activeRun = undefined;
      }
      await this.endIosGrace(runId).catch(() => {});
    }
  }

  private createScheduleReportTool(
    onReport: (report: ScheduleReportInput) => void,
  ): AgentTool<typeof scheduleReportParams> {
    return {
      name: "schedule_report",
      label: "Schedule Report",
      description:
        "Submit the structured final outcome of a scheduled check or task, including importance and optional follow-up check delay.",
      parameters: scheduleReportParams,
      executionMode: "sequential",
      execute: async (_callId, input) => {
        const report: ScheduleReportInput = {
          outcome: input.outcome,
          importance: input.importance,
          summary: input.summary,
          ...(input.nextCheckDelaySeconds !== undefined
            ? { nextCheckDelaySeconds: input.nextCheckDelaySeconds }
            : {}),
          ...(input.nextPrompt ? { nextPrompt: input.nextPrompt } : {}),
          ...(input.error ? { error: input.error } : {}),
        };
        onReport(report);
        const payload = {
          recorded: true,
          outcome: report.outcome,
          importance: report.importance,
        };
        return {
          content: [{ type: "text", text: JSON.stringify(payload) }],
          details: payload,
        };
      },
    };
  }

  private async executeAndSettle(
    rule: ScheduleRule,
    preClaimState: ScheduleRuleState,
    initialRun: ScheduleRunRecord,
    executor: ScheduleEngineExecutor,
    signal: AbortSignal,
  ): Promise<ScheduleRunRecord> {
    let capturedReport: ScheduleReportInput | undefined;
    let execResult: AgentRunResult | undefined;
    let execError: unknown;

    const reportTool = this.createScheduleReportTool((report) => {
      capturedReport = report;
    });
    const extraTools = [
      reportTool,
      ...(this.options.scheduledRunExtraTools?.(rule, initialRun) ?? []),
    ];

    const trace = this.options.tracer?.start(
      "schedule.run",
      "span",
      {
        traceId: "",
        traceName: "schedule.run",
        sessionId: initialRun.sessionId,
      },
      {
        "langfuse.observation.input": rule.prompt,
        "langfuse.observation.metadata.ruleId": rule.id,
        "langfuse.observation.metadata.runId": initialRun.id,
        "langfuse.observation.metadata.executionPolicy": rule.executionPolicy,
        "langfuse.observation.metadata.triggerReason": initialRun.triggerReason,
      },
    );

    try {
      execResult = await executor.run(rule.prompt, {
        taskId: initialRun.taskId,
        sessionId: initialRun.sessionId,
        lane: "schedule",
        approvalMode: rule.executionPolicy === "check_only" ? "local_auto" : "ask",
        scheduleExecutionPolicy: rule.executionPolicy,
        extraTools,
        systemPromptOverrideSuffix: buildScheduledSystemSuffix(rule),
        defaultLanguage: this.options.defaultLanguage?.(),
        traceContext: trace?.context,
        signal,
        // authorized_action 在真正下发可能修改外部的工具前同步落盘 sideEffectDispatched；
        // 若随后进程崩溃，结算可据此把结果标成 unconfirmed，而不是盲目重跑。
        onSideEffectBeforeExecute:
          rule.executionPolicy === "authorized_action"
            ? () => {
                this.store.markRunSideEffectDispatched(initialRun.id);
              }
            : undefined,
        onStep: (event) => {
          if (event.phase === "awaiting_approval" || event.phase === "awaiting_input") {
            this.store.updateScheduleRunStatus(initialRun.id, "awaiting_user");
          } else if (event.phase === "thinking" || event.phase === "tool_start" || event.phase === "tool_end") {
            this.store.updateScheduleRunStatus(initialRun.id, "running");
          }
        },
      });
    } catch (error) {
      execError = error;
    }

    const settledAt = this.now();
    const { settledRun, settledRule } = this.settleRunInTransaction({
      rule,
      preClaimState,
      initialRun,
      settledAt,
      execResult,
      execError,
      capturedReport,
      executor,
    });

    trace?.end({
      "langfuse.observation.output": settledRun.summary ?? "",
      "langfuse.observation.metadata.status": settledRun.status,
      ...(settledRun.importance
        ? { "langfuse.observation.metadata.importance": settledRun.importance }
        : {}),
      ...(settledRun.error
        ? {
            "langfuse.observation.level": "ERROR",
            "langfuse.observation.status_message": settledRun.error.reason,
          }
        : {}),
    });

    this.emitActivity({ kind: "run_settled", ruleId: settledRule.id, runId: settledRun.id });
    if (settledRun.status !== "skipped") {
      try {
        await this.options.onRunSettled?.({
          run: settledRun,
          rule: settledRule,
          isQuietHours: isWithinQuietHours(settledAt, this.getSettings()),
          foregroundActive: this.foregroundActive,
        });
      } catch {
        // do not fail settlement on delivery observer errors
      }
    }

    return settledRun;
  }

  private settleRunInTransaction(input: SettleRunInput): SettleRunResult {
    return settleRunInTransaction(this.store, input, {
      createFollowUpRule: (parentRule, prompt, runAt, now, maxActiveInferredRules) =>
        this.createFollowUpRuleInTx(parentRule, prompt, runAt, now, maxActiveInferredRules),
    });
  }

  private createFollowUpRuleInTx(
    parentRule: ScheduleRule,
    prompt: string,
    runAt: Date,
    now: Date,
    maxActiveInferredRules: number,
  ): string {
    const nowIso = now.toISOString();
    const nextRunAt = runAt.toISOString();
    const trigger: ScheduleTrigger = { kind: "once", runAt: nextRunAt };
    const expiresAt = new Date(
      now.getTime() + DEFAULT_INFERRED_EXPIRES_MS,
    ).toISOString();

    const followUpDedupeKey =
      parentRule.trigger.kind === "once" ? parentRule.dedupeKey : undefined;

    if (followUpDedupeKey) {
      const existing = this.store.findActiveDedupeRule(
        parentRule.origin,
        parentRule.executionPolicy,
        followUpDedupeKey,
      );
      if (existing) {
        const merged: ScheduleRule = {
          ...existing,
          prompt,
          trigger,
          nextRunAt,
          expiresAt,
          chain: {
            rootRuleId: parentRule.chain.rootRuleId,
            followUpCount: Math.max(
              existing.chain.followUpCount,
              parentRule.chain.followUpCount + 1,
            ),
            maxFollowUps: parentRule.chain.maxFollowUps,
          },
          updatedAt: nowIso,
        };
        this.store.updateScheduleRule(merged);
        return merged.id;
      }
    }

    if (parentRule.origin === "agent_inferred") {
      this.evictExcessInferredRules(maxActiveInferredRules, now);
    }

    const childId = `srule_${randomUUID()}`;
    const childRule: ScheduleRule = {
      id: childId,
      title: parentRule.title,
      prompt,
      origin: parentRule.origin,
      ...(followUpDedupeKey ? { dedupeKey: followUpDedupeKey } : {}),
      trigger,
      executionPolicy: parentRule.executionPolicy,
      enabled: true,
      state: "active",
      nextRunAt,
      ...(parentRule.sourceSessionId
        ? { sourceSessionId: parentRule.sourceSessionId }
        : {}),
      ...(parentRule.sourceTaskId ? { sourceTaskId: parentRule.sourceTaskId } : {}),
      chain: {
        rootRuleId: parentRule.chain.rootRuleId,
        followUpCount: parentRule.chain.followUpCount + 1,
        maxFollowUps: parentRule.chain.maxFollowUps,
      },
      misfireGraceSeconds: DEFAULT_ONCE_MISFIRE_GRACE_SECONDS,
      expiresAt,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    this.store.insertScheduleRule(childRule);
    return childRule.id;
  }

  private armNextTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    if (this.closed) return;

    const nowMs = this.now().getTime();
    const executorAvailable = Boolean(this.options.getExecutor());
    let delayMs = Number.POSITIVE_INFINITY;
    for (const rule of this.store.listScheduleRules({ state: "active" })) {
      if (!rule.enabled || !rule.nextRunAt) continue;
      const scheduledMs = Date.parse(rule.nextRunAt);
      if (!Number.isFinite(scheduledMs)) continue;
      // 没有 executor 且已过期时，定时器等到 grace 截止再唤醒，让 reconciler 把规则记为 missed。
      const nextWakeMs = scheduledMs > nowMs || executorAvailable
        ? Math.max(0, scheduledMs - nowMs)
        : Math.max(1, scheduledMs + rule.misfireGraceSeconds * 1000 + 1 - nowMs);
      delayMs = Math.min(delayMs, nextWakeMs);
    }
    if (!Number.isFinite(delayMs)) return;
    if (executorAvailable && this.skippedBackoffUntilMs > nowMs) {
      delayMs = Math.max(delayMs, this.skippedBackoffUntilMs - nowMs);
    }
    // 最长 60 秒唤醒一次：应用挂起后系统定时器可能漂移，短 lookahead 比单次长睡眠更可靠。
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.reconcileDueRules();
    }, Math.min(delayMs, LOOKAHEAD_CAP_MS));
    this.timer.unref?.();
  }

  async syncNative(): Promise<void> {
    const port = this.nativePort;
    if (!port || this.closed) return;
    const nowMs = this.now().getTime();
    const settings = this.store.getScheduleSettings();
    const quietSnapshot: NativeQuietHoursSnapshot = {
      quietHoursEnabled: settings.quietHoursEnabled,
      windows: settings.quietHours.map((w) => ({
        id: w.id,
        startMinute: w.startMinute,
        endMinute: w.endMinute,
        ...(w.daysOfWeek ? { daysOfWeek: [...w.daysOfWeek] } : {}),
        enabled: w.enabled,
      })),
    };
    await port.syncQuietHours(quietSnapshot);
    // 每次 await 后都确认 port 未被替换；旧原生端不能继续覆盖新连接的 alarm/keepalive 状态。
    if (this.closed || this.nativePort !== port) return;

    const active = this.store
      .listScheduleRules({ state: "active" })
      .filter((rule) => {
        if (!rule.enabled || rule.nextRunAt === null) return false;
        const triggerAtMs = Date.parse(rule.nextRunAt);
        return Number.isFinite(triggerAtMs) && triggerAtMs > nowMs;
      });
    const alarms: NativeUpcomingAlarm[] = active.slice(0, MAX_SYNC_ALARMS).map((rule) => {
      const triggerAtMs = Date.parse(rule.nextRunAt!);
      return {
        ruleId: rule.id,
        title: rule.title,
        body: truncateSummary(rule.prompt),
        triggerAtMs,
        silent: isWithinQuietHours(new Date(triggerAtMs), settings),
      };
    });
    await port.syncUpcomingAlarms(alarms);
    if (this.closed || this.nativePort !== port) return;

    const hasRunningCheck =
      this.activeRun !== undefined ||
      this.store.listScheduleRules({ state: "running" }).length > 0;
    const nextTriggerAtMs =
      alarms.length > 0 ? alarms[0]!.triggerAtMs : null;
    const withinShortWindow =
      nextTriggerAtMs !== null && nextTriggerAtMs - nowMs <= ANDROID_SHORT_WINDOW_MS;
    await port.setAndroidKeepAlive({
      active: hasRunningCheck || withinShortWindow,
      hasRunningCheck,
      nextTriggerAtMs,
    });
  }

  async attachNativePort(port: NativeSchedulePort | null): Promise<void> {
    this.nativePort = port ?? undefined;
    if (this.nativePort && !this.closed) {
      // 挂载后先对齐完整快照，再排空原生期间积压的事件，避免重复触发已撤销的 alarm。
      await this.syncNative();
      await this.handleNativeEvents();
    }
  }

  async setForegroundActive(active: boolean): Promise<void> {
    this.foregroundActive = active;
    if (!active) {
      // 退后台时保住正在跑的调度任务，并同步 keepalive/alarm 给原生层。
      await this.beginIosGrace();
      await this.syncNative();
      return;
    }
    // 回到前台立即释放 iOS 宽限，并补跑后台期间到期的规则。
    await this.endIosGrace().catch(() => {});
    await this.reconcileDueRules();
  }

  private async beginIosGrace() {
    const run = this.activeRun;
    const port = this.nativePort;
    if (!run || !port || this.closed || this.foregroundActive) return;
    if (this.iosGrace) return this.iosGrace.pending;
    const grace: NonNullable<ScheduleEngine["iosGrace"]> = { runId: run.runId, port };
    this.iosGrace = grace;
    grace.pending = (async () => {
      try {
        const handle = await port.beginIosBackgroundGrace(`lulu.sched.${run.ruleId}`);
        if (!handle) return;
        // 原生调用返回时 run 或前后台状态可能已变化；过期 handle 立即归还，不能留下后台租约。
        if (this.iosGrace === grace && this.activeRun === run && !this.foregroundActive && !this.closed) grace.handle = handle;
        else await port.endIosBackgroundGrace(handle);
      } finally {
        if (!grace.handle && this.iosGrace === grace) this.iosGrace = undefined;
      }
    })();
    return grace.pending;
  }

  private async endIosGrace(runId?: string) {
    const grace = this.iosGrace;
    if (!grace || (runId && grace.runId !== runId)) return;
    this.iosGrace = undefined;
    if (grace.handle) await grace.port.endIosBackgroundGrace(grace.handle);
    else await grace.pending;
  }

  async handleNativeEvents(
    providedEvents?: readonly NativeScheduleEvent[],
  ): Promise<{ tappedRule?: ScheduleRule; tappedRun?: ScheduleRunRecord }> {
    const events =
      providedEvents ?? (this.nativePort ? await this.nativePort.drainEvents() : []);
    let tappedRuleId: string | undefined;
    let tappedRunId: string | undefined;
    let shouldReconcile = false;

    for (const event of events) {
      if (event.kind === "notification_tapped") {
        tappedRuleId = event.ruleId;
        tappedRunId = event.runId;
        shouldReconcile = true;
      } else if (event.kind === "alarm_fired") {
        shouldReconcile = true;
      } else if (event.kind === "ios_grace_expiring") {
        const grace = this.iosGrace;
        if (grace?.pending && !grace.handle) await grace.pending.catch(() => {});
        // handle 必须与当前 run 匹配；过期的背景到期事件不能误杀新任务。
        if (this.activeRun && !this.foregroundActive && this.iosGrace === grace && grace?.runId === this.activeRun.runId &&
            grace.handle && (!event.handle || event.handle === grace.handle)) {
          this.iosGrace = undefined;
          const taskId = this.activeRun.taskId;
          this.activeRun.abortController.abort(
            new ScheduleError({
              stage: "schedule.ios_grace",
              code: "ERR_AGENT_CANCELLED",
              reason: "iOS background grace window expired",
            }),
          );
          await this.options.getExecutor()?.cancel(taskId).catch(() => {});
        }
      } else if (event.kind === "keepalive_timeout") {
        shouldReconcile = true;
      }
    }

    if (shouldReconcile) {
      await this.reconcileDueRules();
    } else if (events.length > 0) {
      await this.syncNative();
    }

    if (this.closed) return {};

    return {
      ...(tappedRuleId ? { tappedRule: this.getRule(tappedRuleId) } : {}),
      ...(tappedRunId ? { tappedRun: this.getRun(tappedRunId) } : {}),
    };
  }

  async cancelActiveRun(): Promise<void> {
    const running = this.activeRun;
    if (!running) return;
    running.abortController.abort(
      new ScheduleError({
        stage: "schedule.cancel",
        code: "ERR_AGENT_CANCELLED",
        reason: "Scheduled run cancelled",
      }),
    );
    await this.options.getExecutor()?.cancel(running.taskId).catch(() => {});
    await running.promise.catch(() => {});
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    await this.cancelActiveRun();
    await this.endIosGrace().catch(() => {});
    this.activityListeners.clear();
  }
}
