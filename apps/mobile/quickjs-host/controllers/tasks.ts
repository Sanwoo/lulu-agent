import type { AppLocale } from "../../shared/i18n/messages.js";
import type { UserActionRef } from "@lulu/contracts";
import type { AgentExecutionError, AgentShellOutput, AgentStepEvent } from "@lulu/runtime/agent";
import { utf8Tail } from "@lulu/runtime/agent/shell-output";
import type { TraceContext } from "@lulu/runtime/telemetry";
import type { MobileRuntime } from "../../business/application.js";
import { projectRuntimeFailure } from "../../shared/protocol/failures.js";
import type { ClientEvent, ForegroundTaskView } from "../../shared/protocol/index.js";
import { createBareStageError } from "../../shared/stage-error.js";
import { formatMessage } from "../../shared/i18n/messages.js";

const STANDING_BY = formatMessage("runtimeStandingBy");

/** Projects the foreground Agent for attached clients. The task and its controls stay in AgentRuntime. */
export class ForegroundTasks {
  private view: ForegroundTaskView = { pending: false, status: STANDING_BY, reply: "" };
  private preflight?: AbortController;
  private mode?: "text" | "voice";
  private prompt = "";

  constructor(
    private readonly runtime: MobileRuntime,
    private readonly publish: (event: ClientEvent) => void,
  ) {}

  snapshot(): ForegroundTaskView { return this.view; }
  hasTextTask(): boolean { return this.view.pending && this.mode === "text"; }
  /** MCP 首次登录等待系统浏览器与 deep link 回跳，进入后台时不能按普通前台任务中止。 */
  survivesBackground(): boolean { return this.view.pending && this.prompt.trimStart().startsWith("/mcp"); }

  send(prompt: string, language: AppLocale, action: UserActionRef, approvalMode: "ask" | "local_auto" | "yolo") {
    const completion = this.run(prompt, action, { language, approvalMode, mode: "text" });
    // The request receipt precedes task completion, which is delivered as an event.
    // 失败状态已在 run() 的 reject 分支写入 agent.state 事件，这里吞掉 rejection 以免 QuickJS 触发未处理异常。
    void completion.catch(() => {});
    return { requestId: action.event_id };
  }

  runVoice(prompt: string, action: UserActionRef, options: {
    language: AppLocale; approvalMode: "ask" | "local_auto" | "yolo"; traceContext?: TraceContext;
    onStep: (event: AgentStepEvent) => void;
  }) {
    return this.run(prompt, action, { ...options, mode: "voice" });
  }

  private run(prompt: string, action: UserActionRef, options: {
    language: AppLocale; approvalMode: "ask" | "local_auto" | "yolo"; mode: "text" | "voice";
    traceContext?: TraceContext; onStep?: (event: AgentStepEvent) => void;
  }) {
    // 前台只允许一个 Agent 轮次；文本、语音和模型登录共享这一约束。
    if (this.view.pending || this.runtime.agent.models.isBusy || this.runtime.agent.activeForegroundTaskId()) {
      throw new Error(formatMessage("runtimeATaskOrSigninIsActiveStopIt"));
    }
    if (!prompt.trim()) throw new Error(formatMessage("runtimeEnterAMessage"));
    const requestId = action.event_id;
    const abort = new AbortController();
    this.preflight = abort;
    this.mode = options.mode;
    this.prompt = prompt;
    const isText = options.mode === "text";
    const textStart = isText ? { status: formatMessage("runtimeAgentIsThinking"), reply: "", failure: undefined } : {};
    this.set({ ...this.view, pending: true, requestId, taskId: undefined, interaction: undefined, ...textStart });
    return this.runtime.agent.run(prompt, action, event => {
      this.step(event);
      options.onStep?.(event);
    }, {
      mode: options.mode, agentOnly: options.mode === "voice", approvalMode: options.approvalMode,
      defaultLanguage: options.language, signal: abort.signal, traceContext: options.traceContext,
      onShellOutput: event => this.shellOutput(event),
    }).then(result => {
      this.preflight = undefined;
      this.mode = undefined;
      this.prompt = "";
      this.set({ ...this.view, pending: false, taskId: result.taskId, interaction: undefined,
        ...(isText ? { status: STANDING_BY, reply: result.answer } : {}) });
      return result;
    }, error => {
      this.preflight = undefined;
      this.mode = undefined;
      this.prompt = "";
      const execution = error as Partial<AgentExecutionError> | null;
      const cancelled = execution?.code === "ERR_AGENT_CANCELLED" || (abort.signal.aborted && error === abort.signal.reason);
      // 停止未确认与主动取消是不同结果；UI 必须保留确认状态，不能都显示为已停止。
      const unconfirmed = execution?.code === "ERR_AGENT_STOP_UNCONFIRMED";
      const taskId = execution?.taskId ?? this.view.taskId;
      const textFailure = isText ? {
        status: cancelled ? formatMessage("runtimeTaskStopped") : unconfirmed ? formatMessage("runtimeStopResultUnverified") : formatMessage("runtimeCouldNotCompleteTheRequest"),
        failure: cancelled ? undefined : projectRuntimeFailure("agent.run", error, text => this.runtime.redactSecrets(text)),
      } : {};
      this.set({ ...this.view, taskId, pending: false, interaction: undefined, ...textFailure });
      throw error;
    });
  }

  async stop(requestId: string) {
    if (!this.view.pending || requestId !== this.view.requestId) {
      throw createBareStageError({
        stage: "agent.stop",
        code: "ERR_STALE_TASK",
        reason: "The requested foreground turn is no longer active",
      });
    }
    const isText = this.mode === "text";
    // 运行时尚未创建任务时，只能中止 preflight；此时不能声称底层任务已经退出。
    const preflight = this.runtime.agent.activeForegroundTaskId() ? undefined : this.preflight;
    preflight?.abort(createBareStageError({ stage: "agent.prepare", code: "ABORT_ERR", reason: "The foreground turn was cancelled before execution" }));
    const stopped = await this.runtime.cancelForeground();
    const waiting = preflight && this.view.pending && requestId === this.view.requestId;
    const result = waiting ? { state: "cancelling" as const, runtimeExited: false, confirmed: false } : stopped;
    if (requestId === this.view.requestId && (!preflight || waiting)) {
      const status = isText ? result.confirmed ? formatMessage("runtimeTaskStopped") : formatMessage("runtimeStopResultUnverified") : this.view.status;
      this.set({ ...this.view, interaction: undefined, status });
    }
    return result;
  }

  interactionAnswered(taskId: string, interactionId: string) {
    const active = this.view.interaction;
    if (active?.taskId === taskId && active.id === interactionId) this.set({ ...this.view, interaction: undefined });
  }

  refreshInteraction() {
    const current = this.view.interaction;
    if (!current) return;
    const active = this.runtime.agent.currentExecutor()?.getTask(current.taskId)?.interaction;
    // 运行时交互已被回答或替换时，清掉 UI 快照中残留的旧交互。
    if (active?.id !== current.id) this.set({ ...this.view, interaction: undefined });
  }

  newConversation(action: UserActionRef) {
    this.runtime.agent.newConversation(action);
    this.prompt = "";
    this.set({ pending: false, status: STANDING_BY, reply: "" });
  }

  adoptConversation(sessionId: string, action: UserActionRef) {
    if (this.view.pending) throw new Error(formatMessage("runtimeATaskOrSigninIsActiveStopIt"));
    this.runtime.agent.adoptConversationSession(sessionId, action);
    this.prompt = "";
    this.set({ pending: false, status: STANDING_BY, reply: "" });
  }

  private step(event: AgentStepEvent) {
    const interaction = event.interaction && event.taskId ? { ...event.interaction, taskId: event.taskId,
      arrivedAt: this.view.interaction?.id === event.interaction.id ? this.view.interaction.arrivedAt : Date.now() } : undefined;
    this.set({ ...this.view, taskId: event.taskId ?? this.view.taskId, status: this.mode === "text" ? event.summary : this.view.status,
      interaction });
  }

  private shellOutput(output: AgentShellOutput) {
    const previous = this.view.shell;
    const { taskId, callId, command, stream, chunk } = output;
    const current = previous?.callId === callId && previous.taskId === taskId
      ? previous : { taskId, callId, command, text: "", status: "" };
    // 预览只保留 UTF-8 尾部 16 KiB，完整流仍通过 agent.shell 事件逐条下发。
    const shell = stream === "status" ? { ...current, status: chunk }
      : { ...current, status: "", text: utf8Tail(current.text + chunk, 16 * 1024) };
    this.view = { ...this.view, shell };
    this.publish({ type: "agent.shell", output, preview: shell });
  }

  private set(view: ForegroundTaskView) {
    this.view = view;
    this.publish({ type: "agent.state", state: view });
  }
}
