import path from "node:path";
import type { AgentTool, StreamFn } from "@earendil-works/pi-agent-core";
import { InMemoryCredentialStore, type AssistantMessage, type CredentialStore } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  createCodemodeExtension,
  createMcpExtension,
  createToolSearchExtension,
  DefaultResourceLoader,
  ModelRuntime,
  SettingsManager,
  type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import { CHECK_ONLY_ALLOWED_TOOLS } from "../../schedule/check-policy.js";
import type { AgentFailureInfo, AgentScheduleExecutionPolicy } from "../executor.js";
import { resolvePiModelAndStream, type ModelStreamConfig } from "./model-resolver.js";
import { NOOP_TRACER, type LangfuseTracer, type TraceContext } from "../../telemetry/langfuse.js";
import { wrapStreamFnWithLangfuse } from "../../telemetry/llm-observer.js";

export interface PiSessionConfig extends ModelStreamConfig {
  taskTools?: (context: {
    taskId: string;
    sessionId?: string;
    workspaceRoot: string;
    approvalMode: "ask" | "local_auto" | "yolo";
    commandTimeoutMs: number;
    scheduleExecutionPolicy?: AgentScheduleExecutionPolicy;
  }) => { tools: AgentTool<any>[]; skillPaths?: readonly string[] };
  beforeToolCall?: (context: {
    callId: string;
    toolName: string;
    arguments: Record<string, unknown>;
    sessionId: string;
    workspaceRoot: string;
    approvalMode: "ask" | "local_auto" | "yolo";
    scheduleExecutionPolicy?: AgentScheduleExecutionPolicy;
  }) =>
    | Promise<
        | undefined
        | { readonly decision: "allow" }
        | { readonly decision: "ask"; readonly promptPayload: Record<string, unknown> }
        | { readonly decision: "deny"; readonly stage?: string; readonly code: string; readonly reason: string }
      >
    | undefined;
  assembleTurnContext?: (input: {
    taskId: string;
    sessionId: string;
    prompt: string;
  }) =>
    | Promise<
        | {
            readonly contextText?: string;
            readonly images?: Array<{ type: "image"; data: string; mimeType: string }>;
          }
        | undefined
      >
    | {
        readonly contextText?: string;
        readonly images?: Array<{ type: "image"; data: string; mimeType: string }>;
      }
    | undefined;
  customTools?: AgentTool<any>[];
  agentDirectory?: string;
  credentialStore?: CredentialStore;
  redactSecrets?: (text: string) => string;
  /** 打开 MCP OAuth 授权页；App 用系统浏览器打开后，经 deep link 回到 App。 */
  openUrl?: (url: string) => void;
  settings?: Parameters<SettingsManager["applyOverrides"]>[0];
  resources?: Omit<ConstructorParameters<typeof DefaultResourceLoader>[0], "cwd" | "agentDir" | "settingsManager">;
}

const BUILTIN_PI_TOOL_NAMES = [
  "read",
  "bash",
  "powershell",
  "edit",
  "write",
  "grep",
  "find",
  "ls",
] as const;

const FETCH_APIS = new Set(["openai-completions", "openai-responses", "openai-codex-responses", "anthropic-messages"]);

function nativeFetchFailure(error: unknown): AgentFailureInfo | undefined {
  if (!(error instanceof Error) || !("stage" in error) ||
      typeof error.stage !== "string" || !error.stage.startsWith("network.fetch.")) return;
  const code = "code" in error && (typeof error.code === "string" || typeof error.code === "number") ? error.code : undefined;
  const cause = nativeFetchFailure(error.cause);
  return { stage: error.stage, code, reason: error.message, cause };
}

function observeNativeFetchFailures(stream: StreamFn, failures: WeakMap<AssistantMessage, AgentFailureInfo>): StreamFn {
  return async (model, context, options) => {
    if (!FETCH_APIS.has(model.api)) return stream(model, context, options);
    const fetchRequest = options?.fetch ?? globalThis.fetch;
    let latestAttempt = 0;
    let failure: AgentFailureInfo | undefined;
    const source = await stream(model, context, { ...options, fetch: async (...args) => {
      const attempt = ++latestAttempt;
      failure = undefined;
      try {
        return await fetchRequest(...args);
      } catch (error) {
        if (attempt === latestAttempt) failure = nativeFetchFailure(error);
        throw error;
      }
    } });
    // Pi resolves this result before delivering its terminal event. Keep its retry message and journal unchanged.
    void source.result().then(message => {
      if (message.stopReason === "error" && failure) failures.set(message, failure);
    });
    return source;
  };
}

/** Bind the official SDK to App-owned credentials, resources, and model observations. */
export async function createPiModelRuntime(input: {
  config: PiSessionConfig;
  agentDir: string;
  tracer?: LangfuseTracer;
  getTraceContext: () => TraceContext | undefined;
  onGeneration: (context: TraceContext) => void;
}): Promise<{
  model: ReturnType<typeof resolvePiModelAndStream>["model"];
  modelRuntime: ModelRuntime;
  transportFailureFor: (message: AssistantMessage) => AgentFailureInfo | undefined;
}> {
  const { config } = input;
  const { model, streamFn, models } = resolvePiModelAndStream(config);
  const modelRuntime = await ModelRuntime.create({
    credentials: config.credentialStore ?? new InMemoryCredentialStore(),
    modelsPath: path.join(input.agentDir, "models.json"),
    refreshOnCreate: false,
  });
  for (const provider of models?.getProviders() ?? []) modelRuntime.registerNativeProvider(provider);
  if (config.apiKey) await modelRuntime.setRuntimeApiKey(model.provider, config.apiKey);
  const stream = config.streamFn ? streamFn : modelRuntime.streamSimple.bind(modelRuntime);
  const transportFailures = new WeakMap<AssistantMessage, AgentFailureInfo>();
  // Keep the SDK's stream function intact: it owns routing, provider hooks and summary auth.
  modelRuntime.streamSimple = wrapStreamFnWithLangfuse(config.streamFn ? stream : observeNativeFetchFailures(stream, transportFailures), {
    tracer: input.tracer ?? NOOP_TRACER,
    getTraceContext: input.getTraceContext,
    onGeneration: input.onGeneration,
  });
  return {
    model,
    modelRuntime,
    transportFailureFor: (message) => transportFailures.get(message),
  };
}

/** Bind the official SDK to App-owned credentials, resources, and model observations. */
export async function createPiSession(input: {
  config: PiSessionConfig;
  workspaceRoot: string;
  stateDirectory: string;
  sessionManager: import("@earendil-works/pi-coding-agent").SessionManager;
  extension: ExtensionFactory;
  tools: AgentTool<any>[];
  scheduleExecutionPolicy?: AgentScheduleExecutionPolicy;
  tracer?: LangfuseTracer;
  getTraceContext: () => TraceContext | undefined;
  onGeneration: (context: TraceContext) => void;
}) {
  const { config } = input;
  const isCheckOnly = input.scheduleExecutionPolicy === "check_only";
  const agentDir = path.resolve(config.agentDirectory ?? input.stateDirectory);
  const settingsManager = config.settings
    ? SettingsManager.inMemory(config.settings, { projectTrusted: true })
    : SettingsManager.create(input.workspaceRoot, agentDir, { projectTrusted: true });
  if (typeof WebAssembly === "undefined" && config.settings?.images?.autoResize === undefined) {
    // QuickJS mobile runtimes do not expose WebAssembly for Photon image resizing;
    // native camera frames are already downscaled by DeviceCameraHost.
    settingsManager.applyOverrides({ images: { autoResize: false } });
  }
  const { model, modelRuntime, transportFailureFor } = await createPiModelRuntime({
    config,
    agentDir,
    tracer: input.tracer,
    getTraceContext: input.getTraceContext,
    onGeneration: input.onGeneration,
  });

  // check_only 不加载 codemode、tool search 和 MCP，避免后台规则获得动态工具入口或外部连接。
  const extensionFactories = isCheckOnly
    ? [...(config.resources?.extensionFactories ?? []), input.extension]
    : [
        createCodemodeExtension(),
        createToolSearchExtension(),
        createMcpExtension({
          logPath: path.join(agentDir, "mcp.log"),
          // App 的 OAuth 回调是 lulu:// deep link，不在 pi.dev 客户端文档登记的 loopback 地址里，
          // pi-mcp 的 auto 会因此走 DCR（动态客户端注册）并登记这个回调地址。
          ...(config.openUrl ? { openUrl: config.openUrl } : {}),
        }),
        ...(config.resources?.extensionFactories ?? []),
        input.extension,
      ];

  const resources = new DefaultResourceLoader({
    ...config.resources,
    cwd: input.workspaceRoot,
    agentDir,
    settingsManager,
    noThemes: true,
    extensionFactories,
  });
  await resources.reload();
  const settingsErrors = settingsManager.drainErrors();
  if (settingsErrors.length) {
    throw new Error(`Pi settings load failed: ${settingsErrors.map(item => `${item.scope} ${item.path ?? ""}: ${item.error.message}`).join("; ")}`);
  }
  if (isCheckOnly) {
    // 只读模式只保留查文件所需的内置工具；写入和 shell 能力必须在会话创建前移除。
    settingsManager.applyOverrides({ defaultTools: ["read", "ls", "find", "grep"] });
  } else if (settingsManager.getDefaultTools() === undefined) {
    settingsManager.applyOverrides({ defaultTools: ["read", "bash", "edit", "write", "codemode", "tool_search"] });
  }
  const failures = resources.getExtensions().errors;
  if (failures.length) {
    throw new Error(`Pi resource loading failed: ${failures.map(item => `${item.path}: ${item.error}`).join("; ")}`);
  }

  let sessionToolOptions: Partial<Parameters<typeof createAgentSession>[0]> = {};
  if (isCheckOnly) {
    if (config.customTools) {
      // 自定义工具仍要按白名单过滤；单纯替换内置工具会让同名工具绕过 check_only。
      const customNames = new Set(input.tools.map((tool) => tool.name));
      const builtinToExclude = BUILTIN_PI_TOOL_NAMES.filter((name) => !customNames.has(name));
      sessionToolOptions = {
        noTools: "builtin" as const,
        tools: [...CHECK_ONLY_ALLOWED_TOOLS],
        excludeTools: builtinToExclude,
      };
    } else {
      sessionToolOptions = {
        tools: [...CHECK_ONLY_ALLOWED_TOOLS],
      };
    }
  } else if (config.customTools) {
    sessionToolOptions = { noTools: "builtin" as const };
  }

  const { session } = await createAgentSession({
    cwd: input.workspaceRoot,
    agentDir,
    model,
    modelRuntime,
    settingsManager,
    resourceLoader: resources,
    sessionManager: input.sessionManager,
    customTools: input.tools,
    ...sessionToolOptions,
  });
  // 设备命令、审批回执和界面通知依赖确定顺序，因此这里禁止并行执行工具。
  // The App owns one native interaction surface and serial device command receipts.
  session.agent.toolExecution = "sequential";
  return { session, transportFailureFor };
}
