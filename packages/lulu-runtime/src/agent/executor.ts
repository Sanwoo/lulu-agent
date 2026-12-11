import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { UserActionRef } from "@lulu/contracts";

export type AgentExecutionLane = "foreground" | "plugin" | "schedule";
/** check_only 只允许读取和查询；authorized_action 才能执行已获授权的一次性调度动作。 */
export type AgentScheduleExecutionPolicy = "check_only" | "authorized_action";

export interface AgentFailureInfo {
  // 每一层 cause 都保留原始阶段、错误码和原因，避免压平成通用超时或未知错误。
  stage: string;
  code?: string | number;
  reason: string;
  cause?: AgentFailureInfo;
}

export interface AgentToolFailureEvidence {
  callId: string;
  toolName: string;
  stage: string;
  code?: string | number;
  reason: string;
  recovered?: boolean;
}

/** unknown 表示结果无法确认，既不能算成功，也不能归入普通失败。 */
export type AgentTaskState =
  | "queued"
  | "running"
  | "awaiting_approval"
  | "awaiting_input"
  | "cancelling"
  /** 至少一次工具执行成功，存在动作回执。 */
  | "succeeded"
  /** 模型正常结束且没有调用工具，只产生了文字答复（含追问或说明能力不足）。 */
  | "answered"
  | "failed"
  | "cancelled"
  | "unknown";

/**
 * 结构化执行结果，避免从自然语言回复推断用户目标是否完成。
 * acted 有成功工具回执；answered 只有文字答复；unverified 有工具尝试但无一成功；failed 运行失败。
 */
export type AgentRunOutcome = "acted" | "answered" | "unverified" | "failed";

export interface AgentStepEvent {
  step: number;
  phase:
    | "thinking"
    | "tool_start"
    | "tool_end"
    | "awaiting_approval"
    | "awaiting_input"
    | "done"
    | "error";
  toolName?: string;
  summary: string;
  taskId?: string;
  sessionId?: string;
  interaction?: AgentInteraction;
}

export interface AgentRunResult {
  taskId: string;
  sessionId: string;
  answer: string;
  steps: AgentStepEvent[];
  toolCallsCount: number;
  durationMs: number;
  finishReason: string;
  outcome: AgentRunOutcome;
  runtimeExited: boolean;
  executions?: AgentCommandEvidence[];
  artifacts?: Array<{ path: string; sha256: string; size: number }>;
  failure?: AgentFailureInfo;
  toolFailures?: AgentToolFailureEvidence[];
}

export interface AgentCommandEvidence {
  callId: string;
  command: string;
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  aborted: boolean;
  stdout?: string;
  stderr?: string;
}

export interface AgentInteraction {
  id: string;
  kind: "approval" | "question";
  details: Record<string, unknown>;
  expiresAt: string;
}

export interface AgentTask {
  id: string;
  sessionId: string;
  workspaceRoot: string;
  prompt: string;
  lane?: AgentExecutionLane;
  state: AgentTaskState;
  createdAt: string;
  updatedAt: string;
  steps: AgentStepEvent[];
  trace?: { traceId: string; spanId: string };
  interaction?: AgentInteraction;
  result?: AgentRunResult;
  error?: string;
  failure?: AgentFailureInfo;
  toolFailures?: AgentToolFailureEvidence[];
  runtimeExited?: boolean;
}

export interface AgentShellOutput {
  taskId: string;
  callId: string;
  command: string;
  stream: "stdout" | "stderr" | "status";
  chunk: string;
}

export interface AgentRunOptions {
  traceContext?: import("../telemetry/langfuse.js").TraceContext;
  taskId?: string;
  /** Share persisted dialogue history while retaining a distinct task per turn. */
  sessionId?: string;
  workspaceRoot?: string;
  mode?: "voice" | "text";
  /** Approval choice is fixed when this task starts. */
  // ask 可按配置扩大审批；local_auto 保留强制高风险检查；yolo 跳过常规审批。
  approvalMode?: "ask" | "local_auto" | "yolo";
  defaultLanguage?: "zh-CN" | "en-US";
  lane?: AgentExecutionLane;
  extraTools?: AgentTool<any>[];
  systemPromptOverrideSuffix?: string;
  scheduleExecutionPolicy?: AgentScheduleExecutionPolicy;
  onSideEffectBeforeExecute?: () => void;
  onStep?: (event: AgentStepEvent) => void;
  onShellOutput?: (event: AgentShellOutput) => void;
  signal?: AbortSignal;
  resume?: boolean;
}

export type AgentInteractionAnswer =
  | {
      outcome: "allowed-once" | "rejected" | "cancelled";
      userAction?: UserActionRef;
    }
  | { answers: Array<{ id: string; selected: string[]; custom?: string }> }
  | { cancelled: true };

export interface AgentStopResult {
  state: AgentTaskState;
  runtimeExited: boolean;
  confirmed: boolean;
}

export interface AgentExecutor {
  run(prompt: string, options?: AgentRunOptions): Promise<AgentRunResult>;
  sendMessage(taskId: string, message: string, behavior?: "steer" | "followUp"): Promise<"queued" | "handled">;
  getTask(id: string): AgentTask | undefined;
  listTasks(): AgentTask[];
  respond(
    taskId: string,
    requestId: string,
    answer: AgentInteractionAnswer,
  ): void;
  cancel(taskId: string): Promise<AgentStopResult>;
  close(): Promise<void>;
}

export class AgentExecutionError extends Error {
  // 结构化失败随异常传播，调用方无需解析 message 才能定位阶段和底层错误码。
  readonly stage?: string;
  readonly code?: string | number;
  override readonly cause?: unknown;
  readonly failure?: AgentFailureInfo;
  readonly toolFailures?: AgentToolFailureEvidence[];

  constructor(
    message: string,
    public readonly taskId?: string,
    details?: {
      stage?: string;
      code?: string | number;
      cause?: unknown;
      failure?: AgentFailureInfo;
      toolFailures?: AgentToolFailureEvidence[];
    },
  ) {
    super(message);
    this.name = "AgentExecutionError";
    this.stage = details?.stage ?? details?.failure?.stage;
    this.code = details?.code ?? details?.failure?.code;
    if (details?.cause !== undefined) {
      this.cause = details.cause;
    }
    // 没有 stage 时不伪造根因，让调用方按未知结果处理。
    this.failure =
      details?.failure ??
      (this.stage !== undefined
        ? {
            stage: this.stage,
            ...(this.code !== undefined ? { code: this.code } : {}),
            reason: message,
          }
        : undefined);
    this.toolFailures = details?.toolFailures;
  }
}
