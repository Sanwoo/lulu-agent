import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { UserActionRef } from "@lulu/contracts";
import {
  AgentTaskStore,
  assertFreshUiAction,
  type AgentStopResult,
} from "@lulu/runtime/agent";
import { SqliteRuntimeStore } from "@lulu/runtime/storage";
import { createLangfuseTracer } from "@lulu/runtime/telemetry";
import { AgentRuntime } from "./agent/index.js";
import { createGitHubCredentials, createGitHubPrStatusTool, readGitHubToken, type GitHubCredentials } from "./github/pr-status.js";
import { HomeController } from "./home/controller.js";
import { createHomeTools } from "./home/tools.js";
import { createPersonalFactTools, PersonalFacts } from "./memory/personal-facts.js";
import { VoiceConversationStore } from "./voice/conversation-store.js";
import { createBuiltinPluginDefinitions } from "./plugins/builtin/index.js";
import { PluginController } from "./plugins/core/controller.js";
import { uint8ArrayToBase64 } from "./plugins/core/embodied-drivers.js";
import { deviceControlInstructions } from "./prompts/device-control.js";
import { ScheduleRuntime } from "./schedule/runtime.js";
import type { Vault } from "./vault.js";
import { directVoiceToolName } from "../shared/voice-tool-history.js";
import { formatMessage } from "../shared/i18n/messages.js";

const AGENT_SYSTEM_PROMPT =
  deviceControlInstructions +
  "\n家居查询使用 list_home_devices；仅在用户要求控制时，再用返回的 connectionId、applianceId、controlId 和目标 value 调用 control_home_device。用户要看摄像头画面时，用同一 connectionId 和摄像头的 deviceId 调用 capture_home_camera，返回的是单帧真实图像，不是持续预览。工具未提供时，说明当前未启用对应能力。" +
  "\nPR 与云端任务只读查询：使用 github_pr_status 查询 GitHub PR 状态、checks 与 reviews；使用 codex_cloud_status 查询 Codex 云端任务状态。需要定时或延后无打扰复查同一 PR/任务时，调用 manage_schedule（origin 设为 \"agent_inferred\"，executionPolicy 设为 \"check_only\"，使用唯一 dedupeKey，prompt 必须自包含完整 owner/repo/pullNumber 或 taskId 等标识）。";

/** Composition root for the mobile runtime; owns shared resources and domain sub-facades. */
export class MobileRuntime {
  private readonly database = new DatabaseSync("/home/lulu.sqlite");
  private readonly storage = new SqliteRuntimeStore(this.database);
  private readonly facts = new PersonalFacts(this.database);
  readonly voiceConversations = new VoiceConversationStore(this.database);
  readonly uiSessionId = `ui_${randomUUID()}`;
  readonly tracer = createLangfuseTracer({
    baseUrl: process.env.LANGFUSE_BASE_URL,
    publicKey: process.env.LANGFUSE_PUBLIC_KEY,
    secretKey: process.env.LANGFUSE_SECRET_KEY,
    onObservation: (observation) => {
      // 先落本地观测，再通知历史列表；语音工具任务直接以 observation 作为列表项。
      this.storage.saveObservation(observation);
      this.agent?.history.emit(Boolean(directVoiceToolName(observation)));
    },
  });
  readonly agent: AgentRuntime;
  readonly schedule: ScheduleRuntime;
  readonly home: HomeController;
  readonly plugins: PluginController;
  readonly github: GitHubCredentials;
  private closed = false;
  private closing?: Promise<void>;

  constructor(
    private readonly vault: Vault,
    private readonly releaseHost: () => void,
    private readonly openOAuthUrl?: (url: string) => void,
  ) {
    // 先建立共享存储和子域，再组装 Agent；构造中途失败只回滚已经打开的 SQLite。
    try {
      new AgentTaskStore("/home/agent/tasks", this.storage.tasks);
      this.database.exec(
        "CREATE TABLE IF NOT EXISTS home_action_evidence (request_id TEXT PRIMARY KEY, task_id TEXT NOT NULL, evidence TEXT NOT NULL)",
      );

      this.home = new HomeController({
        vault,
        database: this.database,
        assertUiAction: (action) => this.assertUiAction(action),
        isClosed: () => this.closed,
      });

      this.plugins = new PluginController(
        createBuiltinPluginDefinitions({
          codex: {
            tracer: this.tracer,
            traceContext: () => this.agent?.activeForegroundTraceContext("codex"),
          },
        }),
        {
          database: this.database,
          runBackgroundTask: ({ pluginId, prompt }) =>
            this.agent.runPluginBackgroundTask(pluginId, prompt),
          assertUiAction: (action) => this.assertUiAction(action),
          isClosed: () => this.closed,
        },
      );

      this.github = createGitHubCredentials({
        vault,
        assertOpen: () => this.assertOpen(),
        assertUiAction: (action) => this.assertUiAction(action),
        onSecretChanged: (token) => this.registerGitHubSecret(token),
      });
      this.registerGitHubSecret();

      // Agent 与 Schedule 通过惰性 getter 互相引用，避免构造顺序形成循环依赖。
      this.schedule = new ScheduleRuntime({
        store: this.storage,
        getExecutor: () => this.agent?.currentExecutor(),
        getModelStreamConfig: () => this.agent?.models.resolveStreamConfig(),
        tracer: this.tracer,
        defaultLanguage: () => this.agent?.defaultLanguage() ?? "zh-CN",
        assertUiAction: (action) => this.assertUiAction(action),
        isClosed: () => this.closed,
        redactSecrets: (text) => this.redactSecrets(text),
      });

      this.agent = new AgentRuntime({
        vault,
        database: this.database,
        storage: this.storage,
        tracer: this.tracer,
        uiSessionId: this.uiSessionId,
        openOAuthUrl: this.openOAuthUrl,
        assertUiAction: (action) => this.assertUiAction(action),
        redactSecrets: (text) => this.redactSecrets(text),
        isClosed: () => this.closed,
        systemPrompt: AGENT_SYSTEM_PROMPT,
        additionalTools: [
          createGitHubPrStatusTool({ vault: this.vault }),
          ...createPersonalFactTools(this.facts),
        ],
        approvalRequiredTools: ["control_home_device"],
        resolveTaskTools: (context) => {
          const pluginContribution = this.plugins.contribution(context);
          const homeEnabled = this.home.configuration().mode !== "disabled";
          const scheduleTools = this.schedule.createTaskTools({
            taskId: context.taskId,
            sessionId: context.sessionId,
            checkOnly: context.scheduleExecutionPolicy === "check_only",
            isForegroundTask: context.isForegroundTask,
          });
          return {
            tools: [
              ...pluginContribution.tools,
              ...(homeEnabled
                ? createHomeTools({
                    home: this.home.raw,
                    database: this.database,
                    getActiveTaskId: () => context.taskId,
                    isLoginPending: () => this.home.isLoginPending,
                  })
                : []),
              ...scheduleTools,
            ],
            ...(pluginContribution.skillPaths
              ? { skillPaths: pluginContribution.skillPaths }
              : {}),
          };
        },
        evaluateUserTurn: (text) =>
          this.plugins.ai.evaluateUserTurn({ channel: "task", text }),
        beforeToolCall: (call) =>
          this.plugins.ai.evaluateToolCall({
            channel: "task",
            toolName: call.toolName,
            approvalMode: call.approvalMode,
            arguments: call.arguments,
            scheduleExecutionPolicy: call.scheduleExecutionPolicy,
          }),
        assembleTurnContext: async (turn) => {
          const draft = await this.plugins.ai.assembleTurn({
            channel: "task",
            userText: turn.prompt,
          });
          const contextText = draft.contextBlocks
            .map((block) => block.text.trim())
            .filter(Boolean)
            .join("\n");
          const memoryText = this.facts.context(turn.prompt);
          const mergedContext = [contextText, memoryText].filter(Boolean).join("\n\n");
          const images = draft.ephemeralImages.map((img) => ({
            type: "image" as const,
            data: uint8ArrayToBase64(img.bytes),
            mimeType: img.mimeType,
          }));
          if (!mergedContext && images.length === 0) return undefined;
          return {
            ...(mergedContext ? { contextText: mergedContext } : {}),
            ...(images.length > 0 ? { images } : {}),
          };
        },
        beforeExecutorClose: () => this.schedule.cancelActiveRun(),
        onExecutorReady: () => {
          if (!this.closed) {
            // 模型就绪后异步补跑到期规则，不阻塞 Agent 初始化。
            void this.schedule.reconcileDueRules().catch(() => {});
          }
        },
        onTaskPersisted: (task) => this.schedule.handlePersistedTask(task),
        onForegroundTurnSucceeded: (input) =>
          this.schedule.observeForegroundTurn(input),
        onForegroundTurnFinished: (taskId) =>
          this.schedule.clearMutatedTask(taskId),
      });
    } catch (error) {
      this.storage.close();
      throw error;
    }
  }

  private assertOpen(): void {
    if (this.closed) throw new Error(formatMessage("runtimeRuntimeClosed"));
  }

  private assertUiAction(action: UserActionRef): void {
    this.assertOpen();
    assertFreshUiAction(action);
    // UI action 必须属于当前页面实例，防止旧页面在重开后继续操作新运行时。
    if (action.ui_session_id !== this.uiSessionId) {
      throw new Error(formatMessage("runtimeThisPageExpiredOpenItAgain"));
    }
  }

  private registerGitHubSecret(token = readGitHubToken(this.vault)): void {
    if (token && token.length >= 4) {
      this.tracer.registerSecret(token);
    }
  }

  redactSecrets(text: string): string {
    if (!text) return text;
    let scrubbed = text;
    try {
      for (const secret of this.agent.models.secretValues()) {
        scrubbed = scrubbed.replaceAll(secret, "[redacted]");
      }
      for (const slot of ["home", "voice"]) {
        const rawSlot = this.vault.get(slot);
        if (!rawSlot) continue;
        try {
          const parsed = JSON.parse(rawSlot) as Record<string, unknown>;
          for (const val of Object.values(parsed)) {
            if (typeof val === "string" && val.length >= 8 && !val.startsWith("http")) {
              scrubbed = scrubbed.replaceAll(val, "[redacted]");
            }
          }
        } catch {
          // Non-JSON slot or empty.
        }
      }
      const githubToken = readGitHubToken(this.vault);
      if (githubToken && githubToken.length >= 4) {
        scrubbed = scrubbed.replaceAll(githubToken, "[redacted]");
      }
    } catch {
      // Never throw during error redaction.
    }
    return scrubbed;
  }

  async cancelForeground(): Promise<AgentStopResult> {
    this.home.cancelMiotLogin();
    this.home.suspend();
    return this.agent.cancelForeground();
  }

  async close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    // 先切断输入和外部副作用，再按 schedule、agent、plugins、tracer、storage 的顺序收尾。
    // releaseHost 放在最后，确保业务运行时仍能使用原生适配器完成清理。
    this.agent.models.cancelOAuth();
    this.plugins.deactivateBrokers();
    this.home.close();
    this.closing = (async () => {
      try {
        await this.schedule.close().catch(() => {});
        await this.agent.close();
      } finally {
        try {
          await this.plugins.close();
        } finally {
          try {
            await this.tracer.shutdown();
          } finally {
            this.storage.close();
            this.releaseHost();
          }
        }
      }
    })();
    return this.closing;
  }
}
