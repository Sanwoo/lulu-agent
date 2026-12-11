import type { AppLocale } from "../../shared/i18n/messages.js";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { DatabaseSync } from "node:sqlite";
import type {
  AgentRunOptions,
  AgentRunResult,
  AgentScheduleExecutionPolicy,
  AgentTask,
  PiExecutorConfig,
} from "@lulu/runtime/agent";
import type {
  CompatibleApiProtocol,
  CustomEndpointConfig,
  LlmBrandId,
} from "@lulu/runtime/agent/llm-providers";
import type { SqliteRuntimeStore } from "@lulu/runtime/storage";
import type { LangfuseTracer, TraceContext } from "@lulu/runtime/telemetry";
import type { UiActionGuard, Vault } from "../vault.js";
import type { RuntimeFailure } from "../../shared/protocol/failures.js";
import type {
  LlmBrandStatus,
  LlmCatalogSnapshot,
  LlmChannelStatus,
  LlmModelItem,
  LlmOAuthUiEvent,
} from "../../shared/protocol/models.js";

export type {
  LlmBrandStatus,
  LlmCatalogSnapshot,
  LlmChannelStatus,
  LlmModelItem,
  LlmOAuthUiEvent,
} from "../../shared/protocol/models.js";

export interface ModelConfiguration {
  baseUrl: string;
  model: string;
  apiKey: string;
}

export interface LlmModelStreamConfig {
  modelsRegistry: NonNullable<PiExecutorConfig["modelsRegistry"]>;
  providerId: string;
  model: string;
  apiKey?: string;
  baseUrl?: string;
}

/** 单个任务生成工具时可见的上下文；前台标记与 schedule policy 决定工具范围。 */
export interface AgentTaskToolContext {
  taskId: string;
  sessionId?: string;
  workspaceRoot: string;
  approvalMode: "ask" | "local_auto" | "yolo";
  commandTimeoutMs: number;
  scheduleExecutionPolicy?: AgentScheduleExecutionPolicy;
  isForegroundTask: boolean;
}

export interface AgentRunInputOptions {
  signal?: AbortSignal;
  onShellOutput?: AgentRunOptions["onShellOutput"];
  agentOnly?: boolean;
  defaultLanguage?: AppLocale;
  mode?: "text" | "voice";
  approvalMode?: "ask" | "local_auto" | "yolo";
  traceContext?: TraceContext;
}

export type AgentUserTurnGuardResult =
  | {
      readonly decision: "block";
      readonly pluginId?: string;
      readonly stage?: string;
      readonly code?: string;
      readonly reason: string;
      readonly spokenReply?: string;
      readonly cause?: unknown;
    }
  | {
      readonly decision: "handled";
      readonly pluginId?: string;
      readonly spokenReply?: string;
      readonly answer?: string;
    };

/** 组合根注入的依赖与钩子；插件和调度逻辑通过钩子留在 runtime 外层。 */
export interface AgentRuntimeOptions {
  vault: Vault;
  database: DatabaseSync;
  storage: SqliteRuntimeStore;
  tracer: LangfuseTracer;
  uiSessionId: string;
  assertUiAction: UiActionGuard;
  redactSecrets: (text: string) => string;
  isClosed?: () => boolean;
  stateDirectory?: string;
  workspaceRoot?: string;
  /** 打开 MCP OAuth 授权页；移动端经 UI 交给系统浏览器。 */
  openOAuthUrl?: (url: string) => void;
  systemPrompt?: string;
  additionalTools?: AgentTool<any>[];
  resolveTaskTools?: (context: AgentTaskToolContext) => {
    tools: AgentTool<any>[];
    skillPaths?: readonly string[];
  };
  approvalRequiredTools?: readonly string[];
  evaluateUserTurn?: (text: string) => Promise<AgentUserTurnGuardResult | undefined>;
  beforeToolCall?: PiExecutorConfig["beforeToolCall"];
  assembleTurnContext?: PiExecutorConfig["assembleTurnContext"];
  beforeExecutorClose?: () => Promise<void>;
  onExecutorReady?: () => void;
  onTaskPersisted?: (task: AgentTask) => void;
  onForegroundTurnSucceeded?: (input: {
    task: AgentTask;
    result: AgentRunResult;
    userPrompt: string;
  }) => void;
  onForegroundTurnFinished?: (taskId: string) => void;
}

export type { CompatibleApiProtocol, CustomEndpointConfig, LlmBrandId };
