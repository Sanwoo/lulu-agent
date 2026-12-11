import type {
  AgentCommandEvidence,
  AgentFailureInfo,
  AgentStepEvent,
  AgentToolFailureEvidence,
} from "../executor.js";
import type { LangfuseTracer, Observation, TraceContext } from "../../telemetry/langfuse.js";
import { WorkspaceArtifactTracker } from "../tools/index.js";
import { extractErrorCodeFromMessage, extractResultText } from "./pi-failure.js";

export interface PiToolActivityHost {
  workspaceRoot: string;
  startedAt: number;
  maxToolCalls: number;
  tracer?: LangfuseTracer;
  getTraceContext: () => TraceContext | undefined;
  getStep: () => number;
  emit: (event: Omit<AgentStepEvent, "taskId" | "sessionId">) => void;
  isStopped: () => boolean;
  requestFailure: (failure: AgentFailureInfo) => void;
  sanitize: (message: string) => string;
}

/**
 * Owns one turn's tool budget, tool spans, failure evidence and local
 * execution receipts. Approval policy and task terminal state stay outside.
 */
export class PiToolActivityLedger {
  readonly artifacts: WorkspaceArtifactTracker;
  readonly executions: AgentCommandEvidence[] = [];
  readonly toolFailures: AgentToolFailureEvidence[] = [];
  private readonly toolTraces = new Map<string, Observation>();
  private readonly blockedFailures = new Map<string, AgentToolFailureEvidence>();
  private calls = 0;
  private successes = 0;

  constructor(private readonly host: PiToolActivityHost) {
    this.artifacts = new WorkspaceArtifactTracker(host.workspaceRoot, host.startedAt);
  }

  get toolCallsCount(): number {
    return this.calls;
  }

  /** 有成功回执的工具调用数；被拒绝、失败或只在取消前启动的调用不计入。 */
  get successfulToolCalls(): number {
    return this.successes;
  }

  begin(callId: string, toolName: string, args: unknown): void {
    if (this.host.isStopped()) return;
    if (this.host.tracer) {
      this.toolTraces.set(
        callId,
        this.host.tracer.start(
          `agent.tool.${toolName}`,
          "tool",
          this.host.getTraceContext(),
          {
            "langfuse.observation.input": args,
            "langfuse.observation.metadata.callId": callId,
          },
        ),
      );
    }
    // 预算按工具尝试次数计，包含随后失败或被策略拒绝的调用，模型不能靠重试绕过上限。
    this.calls++;
    if (this.calls > this.host.maxToolCalls) {
      this.host.requestFailure({
        stage: "agent.budget",
        code: "ERR_AGENT_TOOL_BUDGET_EXCEEDED",
        reason: "Agent tool budget exceeded",
      });
      return;
    }
    this.host.emit({
      step: this.host.getStep(),
      phase: "tool_start",
      toolName,
      summary: `Pi · ${toolName}`,
    });
  }

  end(
    callId: string,
    toolName: string,
    result: unknown,
    isError?: boolean,
    durationMs?: number,
  ): void {
    if (!this.recordFailureIfAny(callId, toolName, result, isError)) {
      this.successes++;
    }
    this.toolTraces.get(callId)?.end({
      "langfuse.observation.output": result,
      ...(isError ? { "langfuse.observation.level": "ERROR" } : {}),
      ...(durationMs !== undefined
        ? { "langfuse.observation.metadata.durationMs": durationMs }
        : {}),
    });
    this.toolTraces.delete(callId);
    if (!this.host.isStopped()) {
      this.host.emit({
        step: this.host.getStep(),
        phase: "tool_end",
        toolName,
        summary: "@lulu:toolReturned",
      });
    }
  }

  block(failure: AgentToolFailureEvidence): void {
    // 被策略阻断时 tool_result 仍可能晚到；先缓存证据，等 end 时再合并成一条失败记录。
    this.blockedFailures.set(failure.callId, failure);
  }

  closeOpenSpans(): void {
    // 取消或异常可能让工具永远没有 end 事件；关闭开放 span，避免追踪数据悬挂。
    for (const span of this.toolTraces.values()) {
      span.end({ "langfuse.observation.level": "ERROR" });
    }
    this.toolTraces.clear();
  }

  private recordFailureIfAny(
    callId: string,
    toolName: string,
    result: unknown,
    isError?: boolean,
  ): boolean {
    const blocked = this.blockedFailures.get(callId);
    if (blocked) {
      this.blockedFailures.delete(callId);
      this.toolFailures.push({
        ...blocked,
        reason: this.host.sanitize(blocked.reason),
      });
      return true;
    }

    const resultObj =
      result && typeof result === "object" ? (result as Record<string, unknown>) : undefined;
    const details =
      resultObj?.details && typeof resultObj.details === "object"
        ? (resultObj.details as Record<string, unknown>)
        : undefined;
    // Domain tools such as home control return a structured receipt instead of throwing.
    // Only a verified readback counts as a successful tool call; other receipt states stay unconfirmed.
    const value =
      details?.value && typeof details.value === "object"
        ? (details.value as Record<string, unknown>)
        : undefined;
    const receipt =
      value?.receipt && typeof value.receipt === "object"
        ? (value.receipt as Record<string, unknown>)
        : undefined;
    const receiptStatus = typeof receipt?.status === "string" ? receipt.status : undefined;
    const receiptDiagnostics =
      receipt?.diagnostics && typeof receipt.diagnostics === "object"
        ? (receipt.diagnostics as Record<string, unknown>)
        : undefined;
    const receiptError =
      receiptDiagnostics?.error && typeof receiptDiagnostics.error === "object"
        ? (receiptDiagnostics.error as Record<string, unknown>)
        : undefined;
    const failedReceipt = receiptStatus !== undefined && receiptStatus !== "verified";
    const receiptFailure = failedReceipt
      ? {
        stage: typeof receiptDiagnostics?.stage === "string" ? receiptDiagnostics.stage : `tool.${toolName}`,
        code: receiptError?.code ?? receipt?.reason_code,
        reason: (typeof receiptError?.message === "string" && receiptError.message)
          || (typeof receipt?.reason_code === "string" && receipt.reason_code)
          || `Tool "${toolName}" receipt is ${receiptStatus}`,
      }
      : undefined;
    const structured =
      details?.failure ??
      details?.error ??
      receiptFailure ??
      (details && ("stage" in details || "code" in details || "reason" in details)
        ? details
        : undefined);
    const failed = Boolean(isError || details?.failure || details?.error || failedReceipt);

    if (!failed) {
      // 同类工具之后成功一次就标记旧失败已恢复，但保留失败历史供复盘。
      for (const item of this.toolFailures) {
        if (item.toolName === toolName && !item.recovered) {
          item.recovered = true;
        }
      }
      return false;
    }

    let stage = `tool.${toolName}`;
    let code: string | number | undefined;
    let reason = "";

    if (typeof structured === "string") {
      reason = structured;
    } else if (structured && typeof structured === "object") {
      const failure = structured as Record<string, unknown>;
      if (typeof failure.stage === "string" && failure.stage) stage = failure.stage;
      if (typeof failure.code === "string" || typeof failure.code === "number") code = failure.code;
      else if (typeof failure.status === "number") code = failure.status;
      if (typeof failure.reason === "string" && failure.reason) reason = failure.reason;
      else if (typeof failure.message === "string" && failure.message) reason = failure.message;
    }

    if (!reason) {
      const text =
        extractResultText(resultObj?.content) ||
        (typeof result === "string" ? result : "");
      const bracketMatch = text.match(/^\[([A-Za-z0-9_.-]+)\]\s*(.+)$/s);
      if (bracketMatch) {
        code ??= bracketMatch[1];
        reason = bracketMatch[2]!;
      } else {
        reason = text || `Tool "${toolName}" failed`;
      }
    }
    code ??= extractErrorCodeFromMessage(reason);

    this.toolFailures.push({
      callId,
      toolName,
      stage,
      ...(code !== undefined ? { code } : {}),
      reason: this.host.sanitize(reason),
    });
    return true;
  }
}
