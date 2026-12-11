import fs from "node:fs";
import path from "node:path";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import {
  contentText,
  getCurrentSystemMessage,
  type AssistantMessage,
} from "@earendil-works/pi-ai";
import { SessionManager, type AgentSession, type ExtensionFactory } from "@earendil-works/pi-coding-agent";
import {
  evaluateScheduledToolPolicy,
  isCheckOnlyAllowedToolName,
  isSideEffectToolCall,
} from "../../schedule/check-policy.js";
import {
  AgentExecutionError,
  type AgentFailureInfo,
  type AgentInteractionAnswer,
  type AgentRunOptions,
  type AgentStepEvent,
  type AgentTask,
} from "../executor.js";
import type { ToolApprovalRule } from "../governance/index.js";
import { buildAgentTurnSystemAddendum } from "../prompts/index.js";
import { createWorkspaceCodingTools } from "../tools/index.js";
import { createPiSession, type PiSessionConfig } from "./pi-session.js";
import { createPiExtensionUi } from "./pi-extension-ui.js";
import { createOpenAIWebSearch, hasOpenAIWebSearch } from "./openai-web-search.js";
import type { LangfuseTracer, Observation, TraceContext } from "../../telemetry/langfuse.js";
import { extractErrorCodeFromMessage } from "./pi-failure.js";
import type { PiRunLifecycle } from "./pi-run-lifecycle.js";
import type { PiToolActivityLedger } from "./pi-tool-activity.js";

export interface PiTurnSessionConfig extends PiSessionConfig {
  systemPrompt?: string;
  tracer?: LangfuseTracer;
  maxSteps?: number;
  maxToolCalls?: number;
  commandTimeoutMs?: number;
  customTools?: AgentTool<any>[];
  additionalTools?: AgentTool<any>[];
}

export interface PiTurnSessionHost {
  task: AgentTask;
  prompt: string;
  options: AgentRunOptions;
  config: PiTurnSessionConfig;
  sessionsDirectory: string;
  approvalPolicy: ToolApprovalRule;
  isExecutorClosed: () => boolean;
  lifecycle: PiRunLifecycle;
  ledger: PiToolActivityLedger;
  onGeneration: (context: TraceContext) => void;
  emit: (event: Omit<AgentStepEvent, "taskId" | "sessionId">) => void;
  /** 只移除凭据，保留失败阶段、错误码和底层原因。 */
  sanitize: (message: string) => string;
  waitForInteraction: (
    kind: "approval" | "question",
    details: Record<string, unknown>,
    signal?: AbortSignal,
  ) => Promise<AgentInteractionAnswer>;
}

export type PiTurnSessionResult =
  | {
      status: "completed";
      answer: string;
      finishReason: "handled" | "completed";
      step: number;
    }
  | {
      status: "failed";
      answer?: string;
      failure: AgentFailureInfo;
      step: number;
    };

/**
 * Owns one Pi turn's session assembly, extension bridge, event translation and
 * prompt completion. Shutdown and task result projection stay with the runner.
 */
export class PiTurnSession {
  private session?: AgentSession;
  private resolveSession!: (session: AgentSession | undefined) => void;
  private readonly sessionReady = new Promise<AgentSession | undefined>((resolve) => {
    this.resolveSession = resolve;
  });
  private trace?: Observation;
  private initialAssembledConsumed = false;
  private initialAssembledReady = false;
  private initialAssembled: Awaited<ReturnType<NonNullable<PiSessionConfig["assembleTurnContext"]>>> | undefined;
  private lastAssistant?: AssistantMessage;
  private promptHandled = false;
  private readonly commandOutput: string[] = [];
  private readonly extensionErrors: string[] = [];
  private currentStep = 0;
  private transportFailureFor: (message: AssistantMessage) => AgentFailureInfo | undefined = () => undefined;

  constructor(private readonly host: PiTurnSessionHost) {}

  get step(): number {
    return this.currentStep;
  }

  async sendMessage(message: string, behavior: "steer" | "followUp"): Promise<"queued" | "handled"> {
    // 只有官方 session 已触发 before_agent_start 且仍在流式执行时才能追加消息。
    const session = await this.sessionReady;
    if (!session || this.host.lifecycle.isStopped || !session.isStreaming) {
      throw new AgentExecutionError(
        this.host.task.error ?? "Task has no active Pi run",
        this.host.task.id,
        {
          stage: "agent.message",
          code: "ERR_AGENT_TASK_NOT_ACTIVE",
        },
      );
    }
    return behavior === "steer" ? session.steer(message) : session.followUp(message);
  }

  async run(trace: Observation | undefined): Promise<PiTurnSessionResult> {
    this.trace = trace;
    const host = this.host;
    const { task, prompt, options, config } = host;
    fs.mkdirSync(task.workspaceRoot, { recursive: true });

    const sessionFile = SessionManager.findById(
      task.workspaceRoot,
      task.sessionId,
      host.sessionsDirectory,
    );
    if (options.resume && !sessionFile) {
      throw new AgentExecutionError("Persisted session transcript was not found", task.id, {
        stage: "agent.session.resume",
        code: "ERR_SESSION_NOT_FOUND",
      });
    }
    const manager = sessionFile
      ? SessionManager.open(sessionFile)
      : SessionManager.create(task.workspaceRoot, host.sessionsDirectory, { id: task.sessionId });

    const webSearch = createOpenAIWebSearch((event) => {
      if (event.phase === "start") {
        host.ledger.begin(event.callId, "web_search", { type: "provider_hosted" });
      } else {
        host.ledger.end(
          event.callId,
          "web_search",
          event.result,
          event.result?.status === "failed",
        );
      }
    });
    const contribution = config.taskTools?.({
      taskId: task.id,
      sessionId: task.sessionId,
      workspaceRoot: task.workspaceRoot,
      approvalMode: options.approvalMode ?? "ask",
      commandTimeoutMs: config.commandTimeoutMs ?? 300_000,
      scheduleExecutionPolicy: options.scheduleExecutionPolicy,
    });
    const combinedAdditionalTools = [
      ...(config.additionalTools ?? []),
      ...(contribution?.tools ?? []),
      ...(options.extraTools ?? []),
    ];
    const tools = config.customTools
      ? [...config.customTools, ...(options.extraTools ?? [])].filter((tool) =>
          options.scheduleExecutionPolicy === "check_only"
            ? isCheckOnlyAllowedToolName(tool.name)
            : true,
        )
      : createWorkspaceCodingTools({
          taskId: task.id,
          sessionId: task.sessionId,
          workspaceRoot: task.workspaceRoot,
          sessionsDirectory: host.sessionsDirectory,
          commandTimeoutMs: config.commandTimeoutMs ?? 300_000,
          artifacts: host.ledger.artifacts,
          executions: host.ledger.executions,
          shellStarted: (callId) => { host.lifecycle.shellStarted(callId); },
          shellExited: (callId, error) => host.lifecycle.shellExited(callId, error),
          killShells: host.lifecycle.killShells,
          isStopped: () => host.lifecycle.isStopped,
          onShellOutput: options.onShellOutput,
          askUserQuestion: (requestId, questions, signal) =>
            host.waitForInteraction(
              "question",
              {
                requestId,
                sessionId: task.sessionId,
                questions,
              },
              signal,
            ),
          additionalTools: combinedAdditionalTools,
          scheduleExecutionPolicy: options.scheduleExecutionPolicy,
        });

    const extension: ExtensionFactory = (pi) => {
      pi.on("before_agent_start", async (event, ctx) => {
        // sessionReady 在此刻才放开，确保外部消息不会投递给尚未绑定扩展的运行。
        this.resolveSession(this.session);
        const turnPrompt = event.messageType === "user" ? event.prompt : prompt;
        let assembled: Awaited<ReturnType<NonNullable<PiSessionConfig["assembleTurnContext"]>>> | undefined;
        // 初始图文上下文最多消费一次；恢复会话时 SDK 已保留历史，不能重复注入。
        if (!this.initialAssembledConsumed) {
          this.initialAssembledConsumed = true;
          assembled = this.initialAssembledReady
            ? this.initialAssembled
            : event.messageType === "user"
              ? await config.assembleTurnContext?.({
                  taskId: task.id,
                  sessionId: task.sessionId,
                  prompt: turnPrompt,
                })
              : undefined;
        } else if (event.messageType === "user") {
          assembled = await config.assembleTurnContext?.({
            taskId: task.id,
            sessionId: task.sessionId,
            prompt: turnPrompt,
          });
        }
        const setSection = (name: string, value?: string) => {
          const trimmed = value?.trim();
          if (trimmed) event.systemPromptOptions.sections[name] = trimmed;
          else delete event.systemPromptOptions.sections[name];
        };
        const { addendum } = buildAgentTurnSystemAddendum({
          prompt: turnPrompt,
          mode: options.mode,
          defaultLanguage: options.defaultLanguage,
          restoredMessages: manager.buildSessionContext().messages,
          webSearchEnabled: ctx.model ? hasOpenAIWebSearch(ctx.model) : false,
        });
        setSection("app_instructions", config.systemPrompt);
        setSection("turn_context", assembled?.contextText);
        setSection("turn_instructions", addendum);
        setSection("schedule_policy", options.systemPromptOverrideSuffix);
        return undefined;
      });
      pi.on("before_provider_request", (event, ctx) =>
        ctx.model ? webSearch.onPayload(event.payload, ctx.model) : undefined,
      );
      pi.on("provider_stream_event", (event, ctx) => {
        if (ctx.model) return webSearch.onProviderStreamEvent(event.data, ctx.model);
      });
      pi.on("message_end", (event) => {
        if (event.message.role !== "assistant") return;
        webSearch.decorateMessage(event.message);
        // Pi 1.8 起 `errorMessage` 会把最深一层 cause 拼进消息，这是我们要的定位信息；
        // 但它同时被 SDK 原样写进会话历史和界面步骤，所以必须在落盘前只脱敏凭据。
        const errorMessage = (event.message as { errorMessage?: string }).errorMessage;
        if (typeof errorMessage === "string") {
          (event.message as { errorMessage?: string }).errorMessage = host.sanitize(errorMessage);
        }
      });
      pi.on("tool_call", async (event) => {
        if (host.isExecutorClosed() || host.lifecycle.isStopped) {
          return { block: true, reason: "Task was stopped; no further tool execution is permitted." };
        }
        const approvalContext = {
          callId: event.toolCallId,
          toolName: event.toolName,
          arguments: event.input,
          sessionId: task.sessionId,
          workspaceRoot: task.workspaceRoot,
          approvalMode: options.approvalMode ?? "ask",
          scheduleExecutionPolicy: options.scheduleExecutionPolicy,
        };

        // 工具策略按固定优先级叠加：调度限制先于插件策略，check_only 再禁止交互审批，最后才走主机审批。
        const schedulePolicyDecision = options.scheduleExecutionPolicy
          ? evaluateScheduledToolPolicy({
              policy: options.scheduleExecutionPolicy,
              toolName: event.toolName,
              arguments: event.input,
              workspaceRoot: task.workspaceRoot,
            })
          : undefined;
        if (schedulePolicyDecision?.decision === "deny") {
          host.ledger.block({
            callId: event.toolCallId,
            toolName: event.toolName,
            stage: schedulePolicyDecision.stage,
            code: schedulePolicyDecision.code,
            reason: schedulePolicyDecision.reason,
          });
          return {
            block: true,
            reason: `[${schedulePolicyDecision.code}] ${schedulePolicyDecision.reason}`,
          };
        }

        const pluginDecision = await config.beforeToolCall?.(approvalContext);
        if (pluginDecision?.decision === "deny") {
          host.ledger.block({
            callId: event.toolCallId,
            toolName: event.toolName,
            stage: pluginDecision.stage ?? "plugin.policy",
            code: pluginDecision.code,
            reason: pluginDecision.reason,
          });
          return {
            block: true,
            reason: `[${pluginDecision.code}] ${pluginDecision.reason}`,
          };
        }

        if (options.scheduleExecutionPolicy === "check_only") {
          // check_only 既裁剪工具集合，也拒绝任何需要人工审批的插件工具；两项限制缺一不可。
          if (pluginDecision?.decision === "ask") {
            const reason = `Tool "${event.toolName}" requires interactive approval and is denied under check_only schedule policy`;
            host.ledger.block({
              callId: event.toolCallId,
              toolName: event.toolName,
              stage: "schedule.policy",
              code: "ERR_SCHEDULE_CHECK_ONLY_TOOL_DENIED",
              reason,
            });
            return {
              block: true,
              reason: `[ERR_SCHEDULE_CHECK_ONLY_TOOL_DENIED] ${reason}`,
            };
          }
        } else {
          // Host safety policy is always authoritative and can never be bypassed or spoofed by a plugin.
          const hostApprovalDetails = host.approvalPolicy(approvalContext);
          if (hostApprovalDetails) {
            const decision = await host.waitForInteraction("approval", hostApprovalDetails);
            if (!("outcome" in decision) || decision.outcome !== "allowed-once") {
              return { block: true, reason: "User rejected approval request. Do not retry or use alternative methods; state clearly that the operation was rejected." };
            }
          } else if (pluginDecision?.decision === "ask" && approvalContext.approvalMode !== "yolo") {
            const decision = await host.waitForInteraction("approval", {
              ...pluginDecision.promptPayload,
              callId: event.toolCallId,
              toolName: event.toolName,
              sessionId: task.sessionId,
            });
            if (!("outcome" in decision) || decision.outcome !== "allowed-once") {
              return { block: true, reason: "User rejected approval request. Do not retry or use alternative methods; state clearly that the operation was rejected." };
            }
          }
        }

        if (
          options.onSideEffectBeforeExecute &&
          (schedulePolicyDecision?.decision === "allow"
            ? schedulePolicyDecision.sideEffect
            : isSideEffectToolCall(event.toolName, event.input))
        ) {
          // 只有调用已通过全部策略、即将真正执行时才发出副作用回执。
          options.onSideEffectBeforeExecute();
        }

        if (config.customTools && /bash|pwsh|run_code|terminal/.test(event.toolName)) {
          host.lifecycle.shellStarted(event.toolCallId);
        }
      });
      pi.on("tool_result", (event) => {
        if (config.customTools) host.lifecycle.shellExited(event.toolCallId);
        if (["read", "write", "edit"].includes(event.toolName) && !event.isError && typeof event.input.path === "string") {
          host.ledger.artifacts.record(path.resolve(task.workspaceRoot, event.input.path));
        }
      });
      pi.on("context_with_system", (event) => {
        config.tracer?.start("agent.context", "span", this.trace?.context, {
          "langfuse.observation.input": {
            sessionId: task.sessionId,
            history: event.messages.filter(message => message.role !== "system"),
            systemPrompt: getCurrentSystemMessage(event.messages),
          },
        }).end({ "langfuse.observation.output": { historyMessages: event.messages.filter(message => message.role !== "system").length } });
      });
    };

    const { session, transportFailureFor } = await createPiSession({
      config: {
        ...config,
        resources: {
          ...config.resources,
          additionalSkillPaths: [
            ...(config.resources?.additionalSkillPaths ?? []),
            ...(contribution?.skillPaths ?? []),
          ],
        },
      },
      workspaceRoot: task.workspaceRoot,
      stateDirectory: path.dirname(host.sessionsDirectory),
      sessionManager: manager,
      extension,
      tools,
      scheduleExecutionPolicy: options.scheduleExecutionPolicy,
      tracer: config.tracer,
      getTraceContext: () => this.trace?.context,
      onGeneration: (context) => host.onGeneration(context),
    });
    this.session = session;
    this.transportFailureFor = transportFailureFor;
    host.lifecycle.attachSession(session);
    if (host.lifecycle.isStopped) {
      host.lifecycle.settleStartup();
      const failure = host.lifecycle.failure ?? {
        stage: "agent.startup",
        code: "ERR_AGENT_CANCELLED",
        reason: "Task stopped during Pi session startup",
      };
      throw new AgentExecutionError(failure.reason, task.id, { failure });
    }
    host.lifecycle.markExtensionsStarted();
    await session.bindExtensions({
      mode: "rpc",
      uiContext: createPiExtensionUi(session, {
        interact: (kind, details, signal) => host.waitForInteraction(kind, details, signal),
        notify: (message, level) => {
          this.commandOutput.push(message);
          if (level === "error") this.extensionErrors.push(message);
          host.emit({ step: this.currentStep, phase: "thinking", summary: message });
          config.tracer?.start("agent.extension.notice", "span", this.trace?.context, {
            "langfuse.observation.output": message,
            "langfuse.observation.level": level === "error" ? "ERROR" : level === "warning" ? "WARNING" : "DEFAULT",
          }).end();
        },
      }),
      onError: (error) => {
        const reason = `Pi extension ${error.extensionPath} (${error.event}): ${error.error}`;
        this.extensionErrors.push(reason);
        if (error.event === "session_shutdown") host.lifecycle.noteShutdownFailure(reason);
        host.emit({ step: this.currentStep, phase: "error", summary: reason });
        config.tracer?.start("agent.extension.error", "span", this.trace?.context, {
          "langfuse.observation.level": "ERROR",
          "langfuse.observation.status_message": reason,
        }).end();
      },
    });
    host.lifecycle.settleStartup();

    session.subscribe((event) => {
      if (event.type === "message_end" && event.message.role === "assistant") {
        this.lastAssistant = event.message;
      }
      // 订阅只负责翻译 SDK 事件；停机后再晚到的观察事件必须丢弃，终态由 lifecycle 单独裁决。
      if (host.lifecycle.isStopped) return;
      if (
        event.type === "compaction_start" ||
        event.type === "compaction_end" ||
        event.type === "auto_retry_start" ||
        event.type === "auto_retry_end" ||
        event.type === "queue_update"
      ) {
        config.tracer?.start(`agent.pi.${event.type}`, "span", this.trace?.context, {
          "langfuse.observation.output": event,
          ...("errorMessage" in event && event.errorMessage ? {
            "langfuse.observation.status_message": event.errorMessage,
            "langfuse.observation.level": "ERROR",
          } : {}),
        }).end();
        const summary = event.type === "compaction_start" ? "正在整理会话上下文"
          : event.type === "compaction_end" ? event.errorMessage ?? "会话上下文已整理"
          : event.type === "auto_retry_start" ? `模型请求重试 ${event.attempt}/${event.maxAttempts}：${event.errorMessage}`
          : event.type === "auto_retry_end" ? event.finalError ?? "模型请求已恢复"
          : `待处理消息：${event.steering.length + event.followUp.length}`;
        host.emit({ step: this.currentStep, phase: "thinking", summary });
      }
      if (event.type === "turn_start") {
        this.currentStep++;
        // step 预算按模型回合计，工具调用由 ledger 单独限额，不能互相抵扣。
        if (this.currentStep > (config.maxSteps ?? 12)) {
          host.lifecycle.requestFailure({
            stage: "agent.budget",
            code: "ERR_AGENT_STEP_BUDGET_EXCEEDED",
            reason: "Agent step budget exceeded",
          });
          return;
        }
        host.emit({
          step: this.currentStep,
          phase: "thinking",
          summary: "@lulu:runtimeAgentIsThinking",
        });
      } else if (event.type === "tool_execution_start") {
        host.ledger.begin(event.toolCallId, event.toolName, event.args);
      } else if (event.type === "tool_execution_end") {
        host.ledger.end(event.toolCallId, event.toolName, event.result, event.isError, event.durationMs);
      }
    });

    if (host.lifecycle.isStopped) {
      const failure = host.lifecycle.failure ?? {
        stage: "agent.startup",
        code: "ERR_AGENT_CANCELLED",
        reason: "Task stopped before prompt execution",
      };
      throw new AgentExecutionError(failure.reason, task.id, { failure });
    }
    host.lifecycle.startTurn();

    if (config.assembleTurnContext) {
      // prompt 前先拿到图文上下文，供 before_agent_start 复用；消费标记仍保证它只作用于首轮。
      this.initialAssembled = await config.assembleTurnContext({
        taskId: task.id,
        sessionId: task.sessionId,
        prompt,
      });
      this.initialAssembledReady = true;
    }

    await session.prompt(prompt, {
      ...(this.initialAssembled?.images?.length ? { images: this.initialAssembled.images } : {}),
      preflightResult: disposition => { this.promptHandled = disposition === "handled"; },
    });
    await session.waitForIdle();

    if (host.lifecycle.isStopped) {
      const failure = host.lifecycle.failure ?? {
        stage: "agent.cancel",
        code: "ERR_AGENT_CANCELLED",
        reason: task.error ?? "Task cancelled",
      };
      throw new AgentExecutionError(failure.reason, task.id, { failure });
    }

    return this.result(prompt);
  }

  release(): void {
    this.resolveSession(undefined);
  }

  private result(prompt: string): PiTurnSessionResult {
    // 斜杠命令可能被扩展直接处理；只要扩展留下错误，就不能把 handled 结果误报为成功。
    if (this.promptHandled && this.extensionErrors.length > 0) {
      const reason = this.extensionErrors.join("\n");
      return {
        status: "failed",
        failure: {
          stage: "agent.extension",
          code: extractErrorCodeFromMessage(reason) ?? "ERR_EXTENSION_FAILED",
          reason,
        },
        step: this.currentStep,
      };
    }

    const stopReason =
      this.lastAssistant?.stopReason ?? (this.promptHandled ? "stop" : "error");
    const answer = this.lastAssistant
      ? contentText(this.lastAssistant.content).trim()
      : this.promptHandled
        ? this.commandOutput.join("\n") ||
          `Pi command completed: ${prompt.split(/\s/, 1)[0]}`
        : "";

    if (stopReason === "error" || stopReason === "aborted" || !answer) {
      const reason =
        this.lastAssistant?.errorMessage || stopReason || "no terminal response";
      const diagnosticCode = this.lastAssistant?.diagnostics?.find(
        (item) => item.error?.code !== undefined,
      )?.error?.code;
      const code =
        diagnosticCode ??
        extractErrorCodeFromMessage(this.lastAssistant?.errorMessage) ??
        (stopReason === "aborted"
          ? "ERR_AGENT_CANCELLED"
          : !answer && stopReason === "stop"
            ? "ERR_AGENT_EMPTY_RESPONSE"
            : "ERR_AGENT_MODEL_FAILED");
      const cause =
        stopReason === "error" && this.lastAssistant
          ? this.transportFailureFor(this.lastAssistant)
          : undefined;
      return {
        status: "failed",
        answer,
        failure: {
          stage: "agent.model",
          code,
          reason,
          ...(cause ? { cause } : {}),
        },
        step: this.currentStep,
      };
    }

    return {
      status: "completed",
      answer,
      finishReason: this.promptHandled ? "handled" : "completed",
      step: this.currentStep,
    };
  }
}
