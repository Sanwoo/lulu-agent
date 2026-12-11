import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type {
  AgentFailureInfo,
  AgentRunOutcome,
  AgentStopResult,
  AgentTask,
  AgentTaskState,
} from "../executor.js";
import { awaitWithin } from "./async.js";
import { extractObjectCode } from "./pi-failure.js";

export interface PiRunLifecycleHost {
  task: AgentTask;
  stopGraceMs: number;
  updateTask: () => void;
  cancelPendingInteractions: () => void;
  sanitize: (message: string) => string;
}

export interface PiRunSettlement {
  state: AgentTaskState;
  runtimeExited: boolean;
  shutdownFailure?: AgentFailureInfo;
}

/**
 * Owns one run's stop/shutdown authority. Pi session events and result
 * projection may observe this state, but must not mutate it independently.
 */
export class PiRunLifecycle {
  readonly killShells = new Set<() => void>();
  private session?: AgentSession;
  private startupSettled = false;
  private resolveStartup!: (session: AgentSession | undefined) => void;
  private readonly startupDone = new Promise<AgentSession | undefined>((resolve) => {
    this.resolveStartup = resolve;
  });
  private extensionsStarted = false;
  private shutdownPromise?: Promise<void>;
  private shutdownFailure?: string;
  private stopPromise?: Promise<AgentStopResult>;
  private unconfirmedSettlement?: PiRunSettlement;
  private stopped = false;
  private taskFailure?: AgentFailureInfo;
  private readonly pendingShell = new Set<string>();
  private shellDrain?: () => void;
  private shellCleanupFailure?: AgentFailureInfo;
  private timer?: ReturnType<typeof setTimeout>;
  private abort?: () => void;

  constructor(private readonly host: PiRunLifecycleHost) {}

  begin(signal: AbortSignal | undefined, deadlineMs: number): void {
    // 用户取消与 deadline 都归一到同一个停机入口；先到 failure 会保留根因，不被后续错误覆盖。
    this.abort = () => {
      const reasonObj = signal?.reason;
      if (!this.taskFailure) {
        const stage =
          reasonObj && typeof reasonObj === "object" && typeof (reasonObj as { stage?: unknown }).stage === "string"
            ? (reasonObj as { stage: string }).stage
            : "agent.cancel";
        const code = extractObjectCode(reasonObj) ?? "ERR_AGENT_CANCELLED";
        const reason =
          reasonObj instanceof Error
            ? reasonObj.message
            : typeof reasonObj === "string"
              ? reasonObj
              : "Task cancelled";
        this.taskFailure = { stage, code, reason: this.host.sanitize(reason) };
      }
      void this.cancel().catch(() => {});
    };
    signal?.addEventListener("abort", this.abort, { once: true });
    if (signal?.aborted) this.abort();
    this.timer = setTimeout(() => {
      this.requestFailure({
        stage: "agent.deadline",
        code: "ERR_AGENT_DEADLINE_EXCEEDED",
        reason: "Task deadline exceeded",
      });
    }, deadlineMs);
  }

  attachSession(session: AgentSession): void {
    this.session = session;
  }

  settleStartup(): void {
    if (this.startupSettled) return;
    this.startupSettled = true;
    this.resolveStartup(this.session);
  }

  markExtensionsStarted(): void {
    this.extensionsStarted = true;
  }

  requestFailure(failure: AgentFailureInfo): void {
    if (this.taskFailure) return;
    this.taskFailure = failure;
    this.host.task.error = failure.reason;
    void this.cancel().catch(() => {});
  }

  startTurn(): void {
    this.transition("running");
  }

  awaitInteraction(kind: "approval" | "question"): void {
    this.transition(kind === "approval" ? "awaiting_approval" : "awaiting_input");
  }

  resumeAfterInteraction(): void {
    if (
      !this.stopped &&
      (this.host.task.state === "awaiting_approval" ||
        this.host.task.state === "awaiting_input")
    ) {
      this.transition("running");
    }
  }

  /**
   * 正常结束只说明执行循环停止；succeeded 额外要求至少一次成功工具回执。
   * 纯文字答复记为 answered，工具全部失败的运行记为 unknown。
   */
  complete(outcome: AgentRunOutcome): void {
    const state: AgentTaskState =
      outcome === "acted" ? "succeeded"
        : outcome === "answered" ? "answered"
        : "unknown";
    this.transition(state, true);
  }

  async settleFailure(graceMs: number): Promise<PiRunSettlement> {
    if (this.unconfirmedSettlement) return this.unconfirmedSettlement;
    const activeStop = this.stopSettlement();
    if (activeStop) return activeStop;

    const agentExited = await awaitWithin(this.stopRuntime(), graceMs);
    const lateStop = this.stopSettlement();
    if (lateStop) return lateStop;
    if (this.unconfirmedSettlement) return this.unconfirmedSettlement;
    // 嵌套 shell 也属于 runtime；两者都退出才允许把失败判定为已确认。
    const runtimeExited = agentExited && this.pendingShell.size === 0;
    const state = runtimeExited ? "failed" : "unknown";
    const shutdownFailure = runtimeExited
      ? undefined
      : this.shutdownFailureFor(graceMs);
    this.transition(state, runtimeExited);
    if (shutdownFailure) this.captureFailure(shutdownFailure);
    const settlement: PiRunSettlement = {
      state,
      runtimeExited,
      ...(shutdownFailure ? { shutdownFailure } : {}),
    };
    if (!runtimeExited) this.unconfirmedSettlement = settlement;
    return settlement;
  }

  cancel(): Promise<AgentStopResult> {
    if (this.stopPromise) return this.stopPromise;
    if (this.unconfirmedSettlement) {
      this.stopped = true;
      this.host.cancelPendingInteractions();
      for (const kill of this.killShells) kill();
      this.stopPromise = Promise.resolve({
        state: this.unconfirmedSettlement.state,
        runtimeExited: this.unconfirmedSettlement.runtimeExited,
        confirmed: false,
      });
      return this.stopPromise;
    }

    this.stopped = true;
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    this.taskFailure ??= {
      stage: "agent.cancel",
      code: "ERR_AGENT_CANCELLED",
      reason: "Task cancelled",
    };
    this.host.cancelPendingInteractions();
    for (const kill of this.killShells) kill();
    this.transition("cancelling");

    // 停机只执行一次，多个等待方共享同一结果，避免重复 abort/dispose 破坏确认状态。
    this.stopPromise = (async () => {
      const graceMs = this.host.stopGraceMs;
      const agentExited = await awaitWithin(this.stopRuntime(), graceMs);
      const runtimeExited = agentExited && this.pendingShell.size === 0;
      const confirmed = runtimeExited;
      this.transition(confirmed ? "cancelled" : "unknown", runtimeExited);
      if (!confirmed) {
        const stopReason = this.stopReason(
          graceMs,
          "Pi runtime stop exceeded",
        );
        this.host.task.error ??= stopReason;
        this.taskFailure = {
          stage: "agent.shutdown",
          code: "ERR_AGENT_STOP_UNCONFIRMED",
          reason: this.host.sanitize(stopReason),
          ...(this.shellCleanupFailure ? { cause: this.shellCleanupFailure } : {}),
        };
      }
      return {
        state: this.host.task.state,
        runtimeExited,
        confirmed,
      };
    })();
    return this.stopPromise;
  }

  async settleRuntimeExit(milliseconds: number): Promise<PiRunSettlement> {
    if (this.unconfirmedSettlement) return this.unconfirmedSettlement;
    const activeStop = this.stopSettlement();
    if (activeStop) return activeStop;

    const agentExited = await awaitWithin(this.stopRuntime(), milliseconds);
    const lateStop = this.stopSettlement();
    if (lateStop) return lateStop;
    if (this.unconfirmedSettlement) return this.unconfirmedSettlement;
    // 成功回复同样要确认 Pi 会话和本地 shell 已退出，否则结果仍标记为 unknown。
    if (agentExited && this.pendingShell.size === 0) {
      return { state: this.host.task.state, runtimeExited: true };
    }

    const shutdownFailure = this.shutdownFailureFor(milliseconds);
    const settlement: PiRunSettlement = {
      state: "unknown",
      runtimeExited: false,
      shutdownFailure,
    };
    this.unconfirmedSettlement = settlement;
    this.transition("unknown", false);
    this.captureFailure(shutdownFailure);
    return settlement;
  }

  noteShutdownFailure(reason: string): void {
    this.shutdownFailure = reason;
  }

  shellStarted(callId: string): void {
    this.pendingShell.add(callId);
  }

  shellExited(callId: string, error?: Error): void {
    this.pendingShell.delete(callId);
    if (error) {
      this.shellCleanupFailure ??= {
        stage: "shell.cleanup",
        code: extractObjectCode(error) ?? "ERR_SHELL_CLEANUP",
        reason: this.host.sanitize(error.message),
      };
    }
    if (this.pendingShell.size === 0) this.shellDrain?.();
  }

  get hasPendingShells(): boolean {
    return this.pendingShell.size > 0;
  }

  get failure(): AgentFailureInfo | undefined {
    return this.taskFailure;
  }

  captureFailure(failure: AgentFailureInfo): void {
    this.taskFailure ??= failure;
  }

  get isStopped(): boolean {
    return this.stopped;
  }

  dispose(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.session?.dispose();
  }

  detachAbort(signal: AbortSignal | undefined): void {
    if (signal && this.abort) signal.removeEventListener("abort", this.abort);
  }

  private transition(state: AgentTaskState, runtimeExited?: boolean): void {
    this.host.task.state = state;
    if (runtimeExited !== undefined) this.host.task.runtimeExited = runtimeExited;
    this.host.updateTask();
  }

  private stopSettlement(): Promise<PiRunSettlement> | undefined {
    const stopPromise = this.stopPromise;
    return stopPromise?.then((stop) => ({
      state: stop.state,
      runtimeExited: stop.runtimeExited,
    }));
  }

  private shutdownFailureFor(graceMs: number): AgentFailureInfo {
    const stopReason = this.stopReason(graceMs, "Pi session shutdown exceeded");
    const cause = this.shellCleanupFailure;
    return {
      stage: "agent.shutdown",
      code: "ERR_AGENT_STOP_UNCONFIRMED",
      reason: this.host.sanitize(stopReason),
      ...(cause ? { cause } : {}),
    };
  }

  private stopReason(graceMs: number, fallback: string): string {
    return (
      this.shellCleanupFailure?.reason ?? this.shutdownFailure ??
      `${fallback} ${graceMs} ms; startup, extension shutdown or local execution exit is unconfirmed`
    );
  }

  private async stopRuntime(): Promise<void> {
    const session = await this.startupDone;
    if (!session) return;
    // startup 可能尚未完成；一旦拿到 session 就只允许一个 shutdown 链负责 flush 与 dispose。
    this.shutdownPromise ??= (async () => {
      try {
        await session.abort();
        if (this.extensionsStarted) {
          await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
        }
        if (this.shutdownFailure) throw new Error(this.shutdownFailure);
      } finally {
        session.dispose();
      }
      await session.settingsManager.flush();
      const settingsErrors = session.settingsManager.drainErrors();
      if (settingsErrors.length) {
        throw new Error(settingsErrors.map(item => `${item.scope} ${item.path ?? ""}: ${item.error.message}`).join("; "));
      }
      // Codemode can settle the Pi tool before a nested shell has closed.
      // Keep the same shutdown deadline while waiting for the guest receipt.
      if (this.pendingShell.size) {
        await new Promise<void>((resolve) => {
          this.shellDrain = resolve;
        });
        this.shellDrain = undefined;
      }
      if (this.shellCleanupFailure) throw new Error(this.shellCleanupFailure.reason);
    })().catch((error) => {
      this.shutdownFailure = `Pi session shutdown failed: ${error instanceof Error ? error.message : String(error)}`;
      throw error;
    });
    await this.shutdownPromise;
  }
}
