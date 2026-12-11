import path from "node:path";
import {
  contentText,
  type AssistantMessage,
  type CredentialStore,
} from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
  type AgentSession,
} from "@earendil-works/pi-coding-agent";
import { AgentExecutionError, type AgentFailureInfo } from "../executor.js";
import { NOOP_TRACER } from "../../telemetry/langfuse.js";
import { createPiModelRuntime } from "./pi-session.js";
import { extractErrorCodeFromMessage } from "./pi-failure.js";
import type { ModelStreamConfig } from "./model-resolver.js";

export interface CoordinatorSessionConfig extends ModelStreamConfig {
  /** State root for SDK credentials, settings and the coordinator transcript. */
  stateDirectory: string;
  workspaceRoot?: string;
  /** App-owned credential store, shared with the Worker model registry. */
  credentialStore?: CredentialStore;
  /** Defaults to an in-memory transcript; step 10 switches it to a persistent SessionManager. */
  sessionManager?: SessionManager;
}

interface QueuedTurn {
  readonly text: string;
  readonly resolve: (answer: string) => void;
  readonly reject: (error: unknown) => void;
}

/**
 * The persistent coordinator's single conversation lane. It owns one Pi
 * session without Worker tools and processes inputs strictly in arrival order,
 * so two model turns never mutate the same context at once.
 */
export class CoordinatorSession {
  private session?: AgentSession;
  private starting?: Promise<AgentSession>;
  private readonly queue: QueuedTurn[] = [];
  private draining = false;
  private closed = false;
  private lastAssistant?: AssistantMessage;
  private transportFailureFor: (message: AssistantMessage) => AgentFailureInfo | undefined = () => undefined;

  constructor(private readonly config: CoordinatorSessionConfig) {}

  /** Accepts one user turn. The answer resolves after earlier queued turns finish. */
  submit(text: string): Promise<string> {
    if (this.closed) {
      return Promise.reject(closedError());
    }
    const trimmed = text.trim();
    if (!trimmed) {
      return Promise.reject(
        new AgentExecutionError("Coordinator input is empty", undefined, {
          stage: "coordinator.turn",
          code: "ERR_COORDINATOR_INVALID_INPUT",
        }),
      );
    }
    return new Promise<string>((resolve, reject) => {
      this.queue.push({ text: trimmed, resolve, reject });
      void this.drain();
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    while (this.queue.length) {
      const turn = this.queue.shift()!;
      turn.reject(closedError());
    }
    this.session?.dispose();
    this.session = undefined;
    this.starting = undefined;
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (!this.closed && this.queue.length) {
        const turn = this.queue.shift()!;
        try {
          const session = await this.ensureSession();
          if (this.closed) throw closedError();
          this.lastAssistant = undefined;
          await session.prompt(turn.text);
          await session.waitForIdle();
          if (this.closed) throw closedError();
          turn.resolve(this.result());
        } catch (error) {
          turn.reject(this.closed ? closedError() : projectTurnError(error));
        }
      }
    } finally {
      this.draining = false;
    }
  }

  private ensureSession(): Promise<AgentSession> {
    this.starting ??= this.createSession().catch((error) => {
      // A failed startup must not turn every later input into the same stale error.
      this.starting = undefined;
      throw error;
    });
    return this.starting;
  }

  private async createSession(): Promise<AgentSession> {
    const cwd = this.config.workspaceRoot ?? this.config.stateDirectory;
    const agentDir = this.config.stateDirectory;
    const { model, modelRuntime, transportFailureFor } = await createPiModelRuntime({
      config: this.config,
      agentDir,
      tracer: NOOP_TRACER,
      getTraceContext: () => undefined,
      onGeneration: () => undefined,
    });
    this.transportFailureFor = transportFailureFor;

    // A coordinator only talks: no tools, extensions, skills, prompt templates or AGENTS files.
    const settingsManager = SettingsManager.inMemory(undefined, { projectTrusted: true });
    const resourceLoader = new DefaultResourceLoader({
      cwd,
      agentDir,
      settingsManager,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noContextFiles: true,
      noThemes: true,
    });
    await resourceLoader.reload();

    const { session } = await createAgentSession({
      cwd,
      agentDir,
      model,
      modelRuntime,
      settingsManager,
      resourceLoader,
      sessionManager: this.config.sessionManager ?? SessionManager.inMemory(),
      noTools: "all",
    });
    if (this.closed) {
      session.dispose();
      throw closedError();
    }
    session.subscribe((event) => {
      if (event.type === "message_end" && event.message.role === "assistant") {
        this.lastAssistant = event.message;
      }
    });
    this.session = session;
    return session;
  }

  /** Projects the terminal assistant message instead of trusting prompt() to throw. */
  private result(): string {
    const last = this.lastAssistant;
    const stopReason = last?.stopReason ?? "error";
    const answer = last ? contentText(last.content).trim() : "";
    if (stopReason === "error" || stopReason === "aborted" || !answer) {
      const reason = last?.errorMessage || stopReason || "no terminal response";
      const diagnosticCode = last?.diagnostics?.find(
        (item) => item.error?.code !== undefined,
      )?.error?.code;
      const code =
        diagnosticCode ??
        extractErrorCodeFromMessage(last?.errorMessage) ??
        (stopReason === "aborted"
          ? "ERR_COORDINATOR_CANCELLED"
          : !answer && stopReason === "stop"
            ? "ERR_COORDINATOR_EMPTY_ANSWER"
            : "ERR_COORDINATOR_MODEL_FAILED");
      const cause =
        stopReason === "error" && last
          ? this.transportFailureFor(last)
          : undefined;
      const failure: AgentFailureInfo = {
        stage: "coordinator.model",
        code,
        reason,
        ...(cause ? { cause } : {}),
      };
      throw new AgentExecutionError(reason, undefined, { failure, cause });
    }
    return answer;
  }
}

function closedError(): AgentExecutionError {
  return new AgentExecutionError("Coordinator session is closed", undefined, {
    stage: "coordinator.turn",
    code: "ERR_COORDINATOR_CLOSED",
  });
}

function projectTurnError(error: unknown): AgentExecutionError {
  if (error instanceof AgentExecutionError) return error;
  const data = error !== null && typeof error === "object"
    ? error as { stage?: unknown; code?: unknown; message?: unknown }
    : undefined;
  const reason = typeof data?.message === "string" ? data.message : String(error);
  return new AgentExecutionError(reason, undefined, {
    stage: typeof data?.stage === "string" ? data.stage : "coordinator.turn",
    code: typeof data?.code === "string" || typeof data?.code === "number"
      ? data.code
      : "ERR_COORDINATOR_TURN_FAILED",
    cause: error,
  });
}
