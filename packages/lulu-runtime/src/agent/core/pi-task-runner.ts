import {
  AgentExecutionError,
  type AgentFailureInfo,
  type AgentInteractionAnswer,
  type AgentRunOptions,
  type AgentRunOutcome,
  type AgentRunResult,
  type AgentStepEvent,
  type AgentStopResult,
  type AgentTask,
} from "../executor.js";
import {
  InteractionGate,
  type ApprovalActionReplayGuard,
  type ToolApprovalRule,
} from "../governance/index.js";
import type { LangfuseTracer, Observation, TraceContext } from "../../telemetry/langfuse.js";
import { extractObjectCode } from "./pi-failure.js";
import { PiRunLifecycle } from "./pi-run-lifecycle.js";
import { PiToolActivityLedger } from "./pi-tool-activity.js";
import {
  PiTurnSession,
  type PiTurnSessionConfig,
} from "./pi-turn-session.js";

export { awaitWithin } from "./async.js";

export interface PiTaskRunnerConfig extends PiTurnSessionConfig {
  deadlineMs?: number;
  interactionTimeoutMs?: number;
  stopGraceMs?: number;
}

export interface PiTaskRunnerHost {
  config: PiTaskRunnerConfig;
  approvalPolicy: ToolApprovalRule;
  replayGuard: ApprovalActionReplayGuard;
  sessionsDirectory: string;
  isExecutorClosed: () => boolean;
  updateTask: (task: AgentTask) => void;
  onFinished: (taskId: string) => void;
}

/**
 * Binds one official Pi AgentSession to App task records, shell handles,
 * interaction UI, execution budgets and bounded shutdown.
 */
export class PiTaskRunner {
  readonly promise: Promise<AgentRunResult>;
  private readonly interactionGate: InteractionGate;
  private readonly lifecycle: PiRunLifecycle;
  private readonly ledger: PiToolActivityLedger;
  private readonly turnSession: PiTurnSession;
  private trace?: Observation;
  private generationContext?: TraceContext;

  constructor(
    private readonly task: AgentTask,
    private readonly prompt: string,
    private readonly options: AgentRunOptions,
    private readonly host: PiTaskRunnerHost,
  ) {
    this.lifecycle = new PiRunLifecycle({
      task: this.task,
      stopGraceMs: this.host.config.stopGraceMs ?? 3000,
      updateTask: () => this.host.updateTask(this.task),
      cancelPendingInteractions: () => this.interactionGate.cancelPending(),
      sanitize: (message) => this.sanitize(message),
    });
    this.interactionGate = new InteractionGate({
      task: this.task,
      timeoutMs: this.host.config.interactionTimeoutMs ?? 120_000,
      replayGuard: this.host.replayGuard,
      isStopped: () => this.lifecycle.isStopped,
      onAwaiting: (kind) => this.lifecycle.awaitInteraction(kind),
      onResumed: () => this.lifecycle.resumeAfterInteraction(),
      emit: (event) => this.emit(event),
    });
    this.ledger = new PiToolActivityLedger({
      workspaceRoot: this.task.workspaceRoot,
      startedAt: Date.now(),
      maxToolCalls: this.host.config.maxToolCalls ?? 32,
      tracer: this.host.config.tracer,
      getTraceContext: () => this.generationContext ?? this.trace?.context,
      getStep: () => this.turnSession.step,
      emit: (event) => this.emit(event),
      isStopped: () => this.lifecycle.isStopped,
      requestFailure: (failure) => this.lifecycle.requestFailure(failure),
      sanitize: (message) => this.sanitize(message),
    });
    this.turnSession = new PiTurnSession({
      task: this.task,
      prompt: this.prompt,
      options: this.options,
      config: this.host.config,
      sessionsDirectory: this.host.sessionsDirectory,
      approvalPolicy: this.host.approvalPolicy,
      isExecutorClosed: this.host.isExecutorClosed,
      lifecycle: this.lifecycle,
      ledger: this.ledger,
      onGeneration: (context) => { this.generationContext = context; },
      emit: (event) => this.emit(event),
      sanitize: (message) => this.sanitize(message),
      waitForInteraction: (kind, details, signal) => this.waitForInteraction(kind, details, signal),
    });
    // 用微任务延后执行，先让 executor 完成 runner 注册，首个事件才不会因查找不到 runner 而重入失败。
    this.promise = Promise.resolve().then(() => this.execute());
  }

  respond(requestId: string, answer: AgentInteractionAnswer): void {
    this.interactionGate.respond(requestId, answer);
  }

  sendMessage(message: string, behavior: "steer" | "followUp"): Promise<"queued" | "handled"> {
    return this.turnSession.sendMessage(message, behavior);
  }

  cancel(): Promise<AgentStopResult> {
    return this.lifecycle.cancel();
  }

  private emit(event: Omit<AgentStepEvent, "taskId" | "sessionId">): void {
    const item: AgentStepEvent = {
      ...event,
      taskId: this.task.id,
      sessionId: this.task.sessionId,
      interaction: this.task.interaction
        ? structuredClone(this.task.interaction)
        : undefined,
    };
    this.task.steps.push(item);
    // 界面事件只保留最近 300 条，避免长任务无限膨胀；完整结果和工具证据另行汇总。
    if (this.task.steps.length > 300) this.task.steps.shift();
    this.host.updateTask(this.task);
    try {
      this.options.onStep?.(item);
    } catch {
      // optional observer
    }
  }

  private sanitize(message: string): string {
    // 只移除凭据，保留失败阶段、错误码和可定位的底层原因。
    let scrubbed = message;
    const key = (
      this.host.config.apiKey ?? process.env.LLM_API_KEY
    )?.trim();
    if (key && key.length >= 4) {
      scrubbed = scrubbed.replaceAll(key, "[redacted]");
    }
    if (this.host.config.redactSecrets) {
      scrubbed = this.host.config.redactSecrets(scrubbed);
    }
    scrubbed = scrubbed.replace(/(Bearer\s+)[^\s"']+/gi, "$1[redacted]");
    return scrubbed;
  }

  private async waitForInteraction(
    kind: "approval" | "question",
    details: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<AgentInteractionAnswer> {
    const observation = this.host.config.tracer?.start(
      `agent.${kind}`,
      "span",
      this.generationContext ?? this.trace?.context,
      { "langfuse.observation.input": details },
    );
    try {
      const answer = await this.interactionGate.wait(kind, details, signal);
      observation?.end({ "langfuse.observation.output": answer });
      return answer;
    } catch (error) {
      observation?.end({
        "langfuse.observation.level": "ERROR",
        "langfuse.observation.status_message": String(error),
      });
      throw error;
    }
  }

  private async execute(): Promise<AgentRunResult> {
    const { task, prompt, options, host } = this;
    const { config } = host;
    const start = Date.now();
    const trace = config.tracer?.start(
      "agent.run",
      "agent",
      options.traceContext ?? (options.resume && task.trace ? {
        traceId: task.trace.traceId,
        parentSpanId: task.trace.spanId,
        traceName: "agent.run",
        sessionId: task.sessionId,
      } : {
        traceId: "",
        traceName: "agent.run",
        sessionId: task.sessionId,
      }),
      {
        "langfuse.observation.input": prompt,
        "langfuse.observation.metadata.taskId": task.id,
        "langfuse.observation.metadata.mode": options.mode ?? "text",
        "langfuse.observation.metadata.lane": options.lane ?? "foreground",
      },
    );
    this.trace = trace;
    if (trace?.spanId) {
      task.trace = { traceId: trace.context.traceId, spanId: trace.spanId };
      host.updateTask(task);
    }
    let tracedAnswer: string | undefined;
    let traceError = false;
    this.lifecycle.begin(options.signal, config.deadlineMs ?? 180_000);

    try {
      if (this.lifecycle.isStopped) {
        const failure = this.lifecycle.failure ?? {
          stage: "agent.startup",
          code: "ERR_AGENT_CANCELLED",
          reason: "Task cancelled before runtime startup",
        };
        throw new AgentExecutionError(failure.reason, task.id, { failure });
      }

      const turn = await this.turnSession.run(trace);
      if (turn.status === "failed") {
        const failure = this.sanitizeFailure(turn.failure);
        if (turn.answer !== undefined) tracedAnswer = turn.answer;
        throw new AgentExecutionError(
          failure.stage === "agent.extension"
            ? failure.reason
            : `Pi agent did not complete successfully (${failure.reason})`,
          task.id,
          { failure },
        );
      }
      const finalResponse = turn.answer;
      tracedAnswer = finalResponse;

      // 模型回复结束不等同于本地执行结束；会话和嵌套 shell 都收口后才能提交成功状态。
      const shutdownGraceMs = config.stopGraceMs ?? 3000;
      const settlement = await this.lifecycle.settleRuntimeExit(shutdownGraceMs);
      if (settlement.shutdownFailure) {
        task.error = settlement.shutdownFailure.reason;
        throw new AgentExecutionError(settlement.shutdownFailure.reason, task.id, {
          failure: settlement.shutdownFailure,
        });
      }
      if (this.lifecycle.isStopped) {
        const failure = this.lifecycle.failure ?? {
          stage: "agent.cancel",
          code: "ERR_AGENT_CANCELLED",
          reason: task.error ?? "Task cancelled during session shutdown",
        };
        throw new AgentExecutionError(failure.reason, task.id, { failure });
      }

      const recordedArtifacts = this.ledger.artifacts.list();
      const toolFailures = [...this.ledger.toolFailures];
      // 结果只按结构化证据分类：成功工具回执，或已执行完且没有错误通知的扩展命令（如 /mcp login）记为 acted，
      // 纯文字答复记为 answered，工具有尝试但无一成功则无法确认目标完成。不从回复文案推断用户意图。
      const outcome: AgentRunOutcome =
        turn.finishReason === "handled" || this.ledger.successfulToolCalls > 0 ? "acted"
          : this.ledger.toolCallsCount === 0 ? "answered"
          : "unverified";
      const output: AgentRunResult = {
        taskId: task.id,
        sessionId: task.sessionId,
        answer: finalResponse,
        steps: [...task.steps],
        toolCallsCount: this.ledger.toolCallsCount,
        durationMs: Date.now() - start,
        finishReason: turn.finishReason,
        outcome,
        runtimeExited: settlement.runtimeExited,
        ...(this.ledger.executions.length > 0 ? { executions: this.ledger.executions } : {}),
        ...(recordedArtifacts.length > 0 ? { artifacts: recordedArtifacts } : {}),
        ...(toolFailures.length > 0 ? { toolFailures } : {}),
      };

      task.result = output;
      if (toolFailures.length > 0) {
        task.toolFailures = [...toolFailures];
      }
      this.lifecycle.complete(outcome);
      this.emit({ step: turn.step, phase: "done", summary: finalResponse.slice(0, 160) });
      output.steps = [...task.steps];
      host.updateTask(task);
      return output;
    } catch (error) {
      this.lifecycle.settleStartup();
      traceError = true;
      const rawMessage = error instanceof Error ? error.message : "Pi agent execution failed";
      const message = this.sanitize(rawMessage);
      const errorFailure = error instanceof AgentExecutionError ? error.failure : undefined;
      if (errorFailure) {
        this.lifecycle.captureFailure(errorFailure);
      }
      // lifecycle 保留首个根因；后续停机或错误信息只能补足 task.error，不能覆盖原始 stage/code/cause。
      const settlement = await this.lifecycle.settleFailure(
        config.stopGraceMs ?? 3000,
      );
      if (settlement.shutdownFailure && !task.error) {
        task.error = this.sanitize(
          `${message}\n${settlement.shutdownFailure.reason}`,
        );
      }
      task.error ??= message;

      const resolvedFailure: AgentFailureInfo = (() => {
        const knownFailure = this.lifecycle.failure ?? (error instanceof AgentExecutionError ? error.failure : undefined);
        if (knownFailure) return this.sanitizeFailure(knownFailure);
        const errorStage =
          error && typeof error === "object" && typeof (error as { stage?: unknown }).stage === "string"
            ? (error as { stage: string }).stage
            : settlement.state === "unknown"
              ? "agent.shutdown"
              : "agent.execute";
        const errorCode =
          extractObjectCode(error) ??
          (settlement.state === "unknown"
            ? "ERR_AGENT_STOP_UNCONFIRMED"
            : undefined);
        return {
          stage: errorStage,
          ...(errorCode !== undefined ? { code: errorCode } : {}),
          reason: this.sanitize(task.error ?? message),
        };
      })();

      task.failure = resolvedFailure;
      const toolFailures = [...this.ledger.toolFailures];
      if (toolFailures.length > 0) {
        task.toolFailures = [...toolFailures];
      }
      task.result = {
        taskId: task.id,
        sessionId: task.sessionId,
        answer: "",
        steps: [...task.steps],
        toolCallsCount: this.ledger.toolCallsCount,
        durationMs: Date.now() - start,
        finishReason: settlement.state === "cancelled" ? "cancelled" : "failed",
        outcome: "failed",
        runtimeExited: settlement.runtimeExited,
        executions: [...this.ledger.executions],
        artifacts: this.ledger.artifacts.list(),
        failure: resolvedFailure,
        ...(toolFailures.length > 0 ? { toolFailures: [...toolFailures] } : {}),
      };
      this.emit({ step: this.turnSession.step, phase: "error", summary: task.error });
      throw new AgentExecutionError(task.error, task.id, {
        stage: resolvedFailure.stage,
        ...(resolvedFailure.code !== undefined ? { code: resolvedFailure.code } : {}),
        cause: error,
        failure: resolvedFailure,
        ...(toolFailures.length > 0 ? { toolFailures: [...toolFailures] } : {}),
      });
    } finally {
      // 成功和失败都必须走同一清理路径，尤其不能遗漏 runner 槽位和晚到的 tool span。
      this.turnSession.release();
      this.lifecycle.settleStartup();
      this.ledger.closeOpenSpans();
      trace?.end({
        "langfuse.observation.output": tracedAnswer ?? "",
        "langfuse.observation.metadata.toolCallsCount": this.ledger.toolCallsCount,
        "langfuse.observation.metadata.state": task.state,
        ...(task.error ? { "langfuse.observation.status_message": task.error } : {}),
        ...(task.failure ? {
          "langfuse.observation.metadata.failureStage": task.failure.stage,
          ...(task.failure.code !== undefined ? { "langfuse.observation.metadata.failureCode": task.failure.code } : {}),
        } : {}),
        ...(traceError ? { "langfuse.observation.level": "ERROR" } : {}),
      });
      this.lifecycle.detachAbort(options.signal);
      this.lifecycle.dispose();
      this.interactionGate.cancelPending();
      delete task.interaction;
      host.updateTask(task);
      host.onFinished(task.id);
    }
  }

  private sanitizeFailure(failure: AgentFailureInfo): AgentFailureInfo {
    const { cause, ...details } = failure;
    return {
      ...details,
      reason: this.sanitize(details.reason),
      ...(cause ? { cause: this.sanitizeFailure(cause) } : {}),
    };
  }
}
