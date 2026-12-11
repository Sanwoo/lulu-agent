import type { AppLocale } from "../../shared/i18n/messages.js";
import { randomUUID } from "node:crypto";
import type { UserActionRef } from "@lulu/contracts";
import {
  PiAgentExecutor,
  type AgentInteractionAnswer,
  type AgentRunOptions,
  type AgentRunResult,
  type AgentStepEvent,
  type AgentStopResult,
} from "@lulu/runtime/agent";
import {
  syncLuluModelsRegistry,
  type ActiveLlmSelection,
} from "@lulu/runtime/agent/llm-providers";
import type { TraceContext } from "@lulu/runtime/telemetry";
import { VoiceConversationWindow } from "../voice/conversation-window.js";
import { TaskHistoryStore } from "./history.js";
import { LlmModelManager } from "./models.js";
import type { AgentRunInputOptions, AgentRuntimeOptions } from "./types.js";
import { createBareStageError } from "../../shared/stage-error.js";
import { formatMessage } from "../../shared/i18n/messages.js";

/** A launched Worker task: the id is known before execution finishes unless a
 * plugin handled the turn before a Worker existed. */
interface AgentTaskHandle {
  readonly taskId: string | null;
  readonly completion: Promise<AgentRunResult>;
}

/**
 * Starts one foreground-lane Worker without touching UI action checks. The
 * caller owns the single-worker lock; this function only assigns the stable
 * task id and binds the existing task settings.
 */
function startAgentTask(
  executor: Pick<PiAgentExecutor, "run">,
  input: {
    prompt: string;
    sessionId: string;
    options: AgentRunInputOptions;
    onStep: (event: AgentStepEvent) => void;
  },
): { taskId: string; completion: Promise<AgentRunResult> } {
  const taskId = `task_${randomUUID()}`;
  const runOptions: AgentRunOptions = {
    taskId,
    lane: "foreground",
    sessionId: input.sessionId,
    ...(input.options.mode !== undefined ? { mode: input.options.mode } : {}),
    ...(input.options.approvalMode !== undefined ? { approvalMode: input.options.approvalMode } : {}),
    ...(input.options.defaultLanguage !== undefined ? { defaultLanguage: input.options.defaultLanguage } : {}),
    ...(input.options.traceContext !== undefined ? { traceContext: input.options.traceContext } : {}),
    ...(input.options.onShellOutput !== undefined ? { onShellOutput: input.options.onShellOutput } : {}),
    ...(input.options.signal !== undefined ? { signal: input.options.signal } : {}),
    onStep: input.onStep,
  };
  return { taskId, completion: executor.run(input.prompt, runOptions) };
}

/**
 * First-class mobile background Agent host:
 * owns the `PiAgentExecutor` lifecycle and hot rebuilds, lane-isolated foreground and
 * plugin task dispatch, persisted conversation identity, model/OAuth catalog (`models`),
 * and task history read model (`history`).
 */
export class AgentRuntime {
  readonly models: LlmModelManager;
  readonly history: TaskHistoryStore;
  private readonly voiceConversation: VoiceConversationWindow;
  private executor?: PiAgentExecutor;
  private conversationId = `session_${randomUUID()}`;
  private conversationPersisted = false;
  private foregroundTaskId?: string;
  private foregroundBusy = false;
  private readonly activePluginTaskIds = new Set<string>();
  private lastDefaultLanguage: AppLocale = "zh-CN";
  private closed = false;

  constructor(private readonly options: AgentRuntimeOptions) {
    this.voiceConversation = new VoiceConversationWindow(
      15 * 60_000,
      Date.now,
      (id) => this.persistVoiceConversationId(id),
    );
    const savedVoiceId = options.vault.get("voiceConversationId");
    if (/^voice_[a-zA-Z0-9_-]{1,100}$/.test(savedVoiceId)) {
      this.voiceConversation.restore(savedVoiceId);
    }
    this.models = new LlmModelManager({
      vault: options.vault,
      assertUiAction: options.assertUiAction,
      isClosed: () => this.isClosed(),
      isForegroundBusy: () => this.foregroundBusy,
      redactFailureReason: options.redactSecrets,
      hasExecutor: () => Boolean(this.executor),
      getConversationState: () => ({
        id: this.conversationId,
        persisted: this.conversationPersisted,
      }),
      setConversationState: (state) => {
        this.conversationId = state.id;
        this.conversationPersisted = state.persisted;
      },
      onBeforeExecutorRebuild: () => this.closeExecutorForRebuild(),
      onSelectionCommitted: (selection) => {
        this.setExecutorFromSelection(selection);
      },
    });

    this.history = new TaskHistoryStore({
      database: options.database,
      storage: options.storage,
      getTask: (id) => this.executor?.getTask(id),
      isClosed: () => this.isClosed(),
    });

    const raw = options.vault.get("model");
    if (raw) {
      const stored = JSON.parse(raw);
      const envelope = this.models.store.readEnvelope();
      if (
        typeof stored?.conversationId === "string" &&
        /^[a-zA-Z0-9_-]{1,100}$/.test(stored.conversationId)
      ) {
        this.conversationId = stored.conversationId;
        this.conversationPersisted = true;
      }
      if (
        envelope.active &&
        envelope.credentials[envelope.active.providerId] &&
        (envelope.active.providerId !== "custom" ||
          this.models.isValidCustomEndpoint(envelope.custom))
      ) {
        syncLuluModelsRegistry(this.models.registry, envelope);
        this.executor = this.createExecutor(envelope.active);
        // 延后到构造函数完成后通知，让依赖方先完成装配再处理模型就绪。
        queueMicrotask(() => {
          if (!this.isClosed()) {
            this.options.onExecutorReady?.();
          }
        });
      }
    }
  }

  private isClosed(): boolean {
    return this.closed || Boolean(this.options.isClosed?.());
  }

  currentExecutor(): PiAgentExecutor | undefined {
    return this.executor;
  }

  activeForegroundTaskId(): string | undefined {
    return this.foregroundTaskId;
  }

  activeForegroundTraceContext(traceName: string): TraceContext | undefined {
    const trace = this.foregroundTaskId
      ? this.executor?.getTask(this.foregroundTaskId)?.trace
      : undefined;
    return trace
      ? { traceId: trace.traceId, parentSpanId: trace.spanId, traceName }
      : undefined;
  }

  defaultLanguage(): AppLocale {
    return this.lastDefaultLanguage;
  }

  activeConversationId(): string {
    return this.conversationId;
  }

  touchVoiceConversation(): void {
    this.voiceConversation.touch();
  }

  voiceConversationId(): string {
    return this.voiceConversation.current();
  }

  private assertCanChangeConversation(action: UserActionRef): void {
    if (this.isClosed() || this.foregroundBusy || this.models.isBusy) {
      throw new Error(formatMessage("runtimeStopTheCurrentTaskOrCancelSigninFirst"));
    }
    this.options.assertUiAction(action);
  }

  newConversation(action: UserActionRef): void {
    this.assertCanChangeConversation(action);
    this.persistConversationId(`session_${randomUUID()}`);
  }

  adoptConversationSession(
    sessionId: string,
    action: UserActionRef,
  ): { conversationId: string } {
    this.assertCanChangeConversation(action);
    const trimmed = typeof sessionId === "string" ? sessionId.trim() : "";
    if (!/^[a-zA-Z0-9_-]{1,100}$/.test(trimmed)) {
      throw new Error(formatMessage("runtimeInvalidScheduleSession"));
    }
    this.persistConversationId(trimmed);
    return { conversationId: this.conversationId };
  }

  private persistConversationId(conversationId: string): void {
    const raw = this.options.vault.get("model");
    if (raw) {
      this.models.store.updateEnvelope((draft) => {
        draft.conversationId = conversationId;
        return draft;
      });
      this.conversationPersisted = true;
    } else {
      this.conversationPersisted = false;
    }
    this.conversationId = conversationId;
  }

  private persistVoiceConversationId(conversationId: string): void {
    this.options.vault.set("voiceConversationId", conversationId);
  }

  private async evaluatePluginUserTurn(
    text: string,
  ): Promise<{ readonly taskId: string; readonly answer: string } | undefined> {
    const turnGuard = await this.options.evaluateUserTurn?.(text);
    if (!turnGuard) return undefined;
    if (turnGuard.decision === "block") {
      const message =
        turnGuard.spokenReply && turnGuard.spokenReply !== turnGuard.reason
          ? `${turnGuard.spokenReply} (${turnGuard.reason})`
          : turnGuard.reason;
      throw createBareStageError({ stage:
          turnGuard.stage ??
          `${turnGuard.pluginId ?? "plugin"}:ai.interceptUserTurn`, code: turnGuard.code ?? "ERR_PLUGIN_USER_TURN_BLOCKED", reason: message }, { ...(turnGuard.spokenReply ? { spokenReply: turnGuard.spokenReply } : {}), ...(turnGuard.cause !== undefined ? { cause: turnGuard.cause } : {}) });
    }
    return {
      taskId: "",
      answer: turnGuard.answer ?? turnGuard.spokenReply ?? "",
    };
  }

  private createExecutor(selection: ActiveLlmSelection): PiAgentExecutor {
    const stateDirectory = this.options.stateDirectory ?? "/home/agent";
    const workspaceRoot = this.options.workspaceRoot ?? "/workspace";
    process.env.PI_CODING_AGENT_DIR = stateDirectory;
    const credential =
      this.models.store.readEnvelope().credentials[selection.providerId];
    if (credential?.type === "api_key" && credential.key) {
      this.options.tracer.registerSecret(credential.key);
    }
    return new PiAgentExecutor({
      tracer: this.options.tracer,
      modelsRegistry: this.models.registry,
      credentialStore: this.models.store,
      providerId: selection.providerId,
      model: selection.modelId,
      stateDirectory,
      workspaceRoot,
      redactSecrets: this.options.redactSecrets,
      ...(this.options.openOAuthUrl ? { openUrl: this.options.openOAuthUrl } : {}),
      taskPersistence: {
        load: this.options.storage.tasks.load,
        save: (task) => {
          // 先持久化，再通知 schedule 和历史页，保证观察者读到的是同一条任务快照。
          this.options.storage.tasks.save(task);
          this.options.onTaskPersisted?.(task);
          this.history.emit(true);
        },
      },
      approvalUiSessionId: this.options.uiSessionId,
      requireApprovalForAllWrites: true,
      maxConcurrentTasks: 3,
      // lane 隔离防止插件或调度任务抢占用户正在等待的前台执行位。
      laneLimits: {
        foreground: 1,
        plugin: 1,
        schedule: 1,
      },
      deadlineMs: 600_000,
      ...(this.options.systemPrompt !== undefined
        ? { systemPrompt: this.options.systemPrompt }
        : {}),
      ...(this.options.additionalTools
        ? { additionalTools: this.options.additionalTools }
        : {}),
      ...(this.options.resolveTaskTools
        ? {
            taskTools: (context) =>
              this.options.resolveTaskTools!({
                ...context,
                sessionId:
                  context.sessionId ??
                  this.executor?.getTask(context.taskId)?.sessionId,
                isForegroundTask: context.taskId === this.foregroundTaskId,
              }),
          }
        : {}),
      ...(this.options.beforeToolCall
        ? { beforeToolCall: this.options.beforeToolCall }
        : {}),
      ...(this.options.assembleTurnContext
        ? { assembleTurnContext: this.options.assembleTurnContext }
        : {}),
      ...(this.options.approvalRequiredTools
        ? { approvalRequiredTools: this.options.approvalRequiredTools }
        : {}),
    });
  }

  private async closeExecutorForRebuild(): Promise<void> {
    // 先停止会引用旧 executor 的调度与插件后台任务，再关闭连接。
    await this.options.beforeExecutorClose?.().catch(() => {});
    for (const bgTaskId of this.activePluginTaskIds) {
      await this.executor?.cancel(bgTaskId).catch(() => {});
    }
    await this.executor?.close();
    this.executor = undefined;
  }

  private setExecutorFromSelection(selection: ActiveLlmSelection): void {
    // 模型选择提交后立即热切换；新会话身份已由 vault 事务一并刷新。
    this.executor = this.createExecutor(selection);
    if (!this.isClosed()) {
      this.options.onExecutorReady?.();
    }
  }

  async run(
    prompt: string,
    action: UserActionRef,
    onStep: (event: AgentStepEvent) => void,
    options: AgentRunInputOptions = {},
  ): Promise<{ answer: string; taskId: string; runtimeExited: boolean }> {
    this.options.assertUiAction(action);
    const started = await this.startTask(prompt, options, onStep);
    return { ...started, taskId: started.taskId ?? "" };
  }

  /**
   * Internal single-task entry without a UI action. The foreground UI keeps its
   * own guard in `run`; voice/coordinator dispatch can start the same Worker and
   * receives the stable task id before completion.
   */
  async startTask(
    prompt: string,
    options: AgentRunInputOptions = {},
    onStep: (event: AgentStepEvent) => void = () => {},
  ): Promise<{ answer: string; taskId: string | null; runtimeExited: boolean }> {
    const handle = await this.launchTask(prompt, options, onStep);
    const result = await handle.completion;
    return {
      answer: result.answer,
      taskId: handle.taskId,
      runtimeExited: result.runtimeExited,
    };
  }

  /** Starts one Worker and returns its task id before the model finishes. */
  async launchTask(
    prompt: string,
    options: AgentRunInputOptions = {},
    onStep: (event: AgentStepEvent) => void = () => {},
  ): Promise<AgentTaskHandle> {
    // foregroundBusy 是单实例锁；插件提前处理请求时也必须在返回前释放。
    if (this.isClosed() || this.foregroundBusy || this.models.isBusy) {
      throw new Error(formatMessage("runtimeATaskOrSigninIsActiveStopIt"));
    }
    const text = prompt.trim();
    if (!text) throw new Error(formatMessage("runtimeEnterAMessage"));
    options.signal?.throwIfAborted();

    this.foregroundBusy = true;
    const sessionId =
      options.mode === "voice"
        ? this.voiceConversation.begin()
        : this.conversationId;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      if (this.foregroundTaskId) {
        this.options.onForegroundTurnFinished?.(this.foregroundTaskId);
      }
      if (options.mode === "voice") this.voiceConversation.finish();
      this.foregroundBusy = false;
      this.foregroundTaskId = undefined;
    };
    try {
      const handled = await this.evaluatePluginUserTurn(text);
      options.signal?.throwIfAborted();
      if (handled) {
        release();
        return {
          taskId: null,
          completion: Promise.resolve({
            taskId: "",
            sessionId,
            answer: handled.answer,
            steps: [],
            toolCallsCount: 0,
            durationMs: 0,
            finishReason: "handled",
            outcome: "acted",
            runtimeExited: true,
          }),
        };
      }
      if (!this.executor) {
        throw new Error(formatMessage("runtimeConfigureAChatModelInConnectionsFirst"));
      }
      if (!this.conversationPersisted && this.options.vault.get("model")) {
        this.models.store.updateEnvelope((draft) => {
          draft.conversationId = this.conversationId;
          return draft;
        });
        this.conversationPersisted = true;
      }
      this.lastDefaultLanguage =
        options.defaultLanguage ?? this.lastDefaultLanguage;
      const handle = startAgentTask(this.executor, {
        prompt: text,
        sessionId,
        options,
        onStep,
      });
      this.foregroundTaskId = handle.taskId;
      const completion = handle.completion
        .then((result) => {
          const completedTask =
            this.executor?.getTask(result.taskId) ??
            this.options.storage.task(result.taskId);
          if (completedTask && completedTask.state === "succeeded") {
            this.options.onForegroundTurnSucceeded?.({
              task: completedTask,
              result,
              userPrompt: text,
            });
          }
          return result;
        })
        .finally(release);
      return { taskId: handle.taskId, completion };
    } catch (error) {
      release();
      throw error;
    }
  }

  async runPluginBackgroundTask(
    pluginId: string,
    prompt: string,
  ): Promise<{ readonly taskId: string; readonly answer: string }> {
    const text = prompt.trim();
    if (!text) {
      throw createBareStageError({
        stage: `plugin:${pluginId}:ai.runBackgroundTask`,
        code: "ERR_PLUGIN_EMPTY_PROMPT",
        reason: formatMessage("runtimeEnterAMessage"),
      });
    }
    if (this.isClosed() || this.models.isOAuthActive) {
      throw Object.assign(
        new Error(formatMessage("runtimeATaskOrSigninIsActiveStopIt")),
        {
          stage: `plugin:${pluginId}:ai.runBackgroundTask`,
          code: "ERR_PLUGIN_RUNTIME_BUSY",
        },
      );
    }
    if (this.activePluginTaskIds.size >= 1) {
      // 后台插件共用一个执行槽，避免多个无界面任务同时消耗模型和工具资源。
      throw Object.assign(
        new Error("Another plugin background task is already running"),
        {
          stage: `plugin:${pluginId}:ai.runBackgroundTask`,
          code: "ERR_PLUGIN_BACKGROUND_TASK_BUSY",
        },
      );
    }
    const handled = await this.evaluatePluginUserTurn(text);
    if (handled) {
      return handled;
    }
    if (!this.executor) {
      throw Object.assign(
        new Error(formatMessage("runtimeConfigureAChatModelInConnectionsFirst")),
        {
          stage: `plugin:${pluginId}:ai.runBackgroundTask`,
          code: "ERR_PLUGIN_MODEL_UNCONFIGURED",
        },
      );
    }
    const bgTaskId = `task_plugin_${randomUUID()}`;
    this.activePluginTaskIds.add(bgTaskId);
    try {
      const result = await this.executor.run(text, {
        taskId: bgTaskId,
        lane: "plugin",
        sessionId: `plugin_${pluginId}_${randomUUID()}`,
        mode: "text",
        approvalMode: "ask",
        onStep: (event) => {
          if (event.interaction) {
            // 后台任务没有交互 UI；审批和提问立即拒绝，避免任务永久悬挂。
            try {
              this.executor?.respond(
                bgTaskId,
                event.interaction.id,
                event.interaction.kind === "approval"
                  ? { outcome: "rejected" }
                  : { cancelled: true },
              );
            } catch {
              // Interaction already settled or task cancelled.
            }
          }
        },
      });
      return { taskId: result.taskId, answer: result.answer };
    } finally {
      this.activePluginTaskIds.delete(bgTaskId);
    }
  }

  respond(
    taskId: string,
    requestId: string,
    answer: AgentInteractionAnswer,
  ): void {
    if (this.isClosed() || !this.executor) {
      throw new Error(formatMessage("runtimeRuntimeUnavailable"));
    }
    this.executor.respond(taskId, requestId, answer);
  }

  sendMessage(
    taskId: string,
    message: string,
    behavior: "steer" | "followUp",
    action: UserActionRef,
  ): Promise<"queued" | "handled"> {
    this.options.assertUiAction(action);
    if (this.isClosed() || !this.executor) {
      throw new Error(formatMessage("runtimeRuntimeUnavailable"));
    }
    if (taskId !== this.foregroundTaskId) {
      throw new Error("Task has no active Pi run");
    }
    return this.executor.sendMessage(taskId, message, behavior);
  }

  async cancelForeground(): Promise<AgentStopResult> {
    this.models.cancelOAuth();
    const taskId = this.foregroundTaskId;
    if (taskId && this.executor) {
      return this.executor.cancel(taskId);
    }
    return { state: "cancelled", runtimeExited: true, confirmed: true };
  }

  async cancelTask(taskId: string): Promise<AgentStopResult> {
    if (this.isClosed() || !this.executor) {
      throw new Error(formatMessage("runtimeRuntimeUnavailable"));
    }
    if (taskId === this.foregroundTaskId) {
      return this.cancelForeground();
    }
    return this.executor.cancel(taskId);
  }

  async close(): Promise<void> {
    this.closed = true;
    this.models.cancelOAuth();
    for (const bgTaskId of this.activePluginTaskIds) {
      void this.executor?.cancel(bgTaskId).catch(() => {});
    }
    try {
      await this.executor?.close();
    } finally {
      this.executor = undefined;
      this.history.clearListeners();
    }
  }
}
