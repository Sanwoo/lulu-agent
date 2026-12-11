import { randomUUID } from "node:crypto";
import type { UserActionRef } from "@lulu/contracts";
import { assertFreshUiAction } from "./authorization.js";
import type {
  AgentInteractionAnswer,
  AgentStepEvent,
  AgentTask,
} from "../executor.js";

// 与审批 30 秒有效期同步，消费记录只需覆盖重放窗口。
const REPLAY_WINDOW_MS = 31_000;
// 有界记录表防止长运行进程被历史审批 ID 撑大。
const MAX_CONSUMED_ACTIONS = 512;

/**
 * Enforces UI session binding and single-use replay protection for explicit
 * user approval actions across tasks within the same executor instance.
 */
export class ApprovalActionReplayGuard {
  private readonly consumed = new Map<string, number>();

  constructor(private readonly approvalUiSessionId?: string) {}

  verifyAndConsume(action?: UserActionRef): void {
    if (!this.approvalUiSessionId) return;
    if (!action) throw new Error("A fresh explicit UI action is required");
    const now = Date.now();
    assertFreshUiAction(action, now);
    // UI session 绑定避免另一个窗口回放同一次点击。
    if (action.ui_session_id !== this.approvalUiSessionId) {
      throw new Error("Approval belongs to a different UI session");
    }
    for (const [id, captured] of this.consumed) {
      if (captured < now - REPLAY_WINDOW_MS) this.consumed.delete(id);
    }
    if (this.consumed.has(action.event_id)) {
      throw new Error("Approval action was already consumed");
    }
    if (this.consumed.size >= MAX_CONSUMED_ACTIONS) {
      throw new Error("Approval action capacity exceeded");
    }
    this.consumed.set(action.event_id, Date.parse(action.captured_at));
  }
}

export interface InteractionGateContext {
  task: AgentTask;
  timeoutMs: number;
  replayGuard: ApprovalActionReplayGuard;
  isStopped: () => boolean;
  onAwaiting: (kind: "approval" | "question") => void;
  onResumed: () => void;
  emit: (event: Omit<AgentStepEvent, "taskId" | "sessionId">) => void;
}

/**
 * Coordinates a single task's suspended `approval` or `question` interaction:
 * manages expiration timers, abort signals, answer validation, and state restoration.
 */
export class InteractionGate {
  private pending?: {
    id: string;
    settle: (answer: AgentInteractionAnswer) => void;
  };

  constructor(private readonly context: InteractionGateContext) {}

  wait(
    kind: "approval" | "question",
    details: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<AgentInteractionAnswer> {
    const { task, timeoutMs, isStopped, onAwaiting, onResumed, emit } = this.context;
    if (isStopped() || signal?.aborted) {
      return Promise.resolve(
        kind === "approval" ? { outcome: "cancelled" } : { cancelled: true },
      );
    }
    if (this.pending) {
      // 单任务只挂起一个交互，否则回执无法稳定归属到审批或提问。
      return Promise.reject(
        new Error("Concurrent interactive requests are not supported"),
      );
    }
    const id = randomUUID();
    task.interaction = {
      id,
      kind,
      details,
      expiresAt: new Date(Date.now() + timeoutMs).toISOString(),
    };
    onAwaiting(kind);
    return new Promise((resolve) => {
      const dismiss = () =>
        settle(
          kind === "approval" ? { outcome: "cancelled" } : { cancelled: true },
        );
      const timer = setTimeout(dismiss, timeoutMs);
    // 超时、abort 和用户回答都走唯一结算入口，确保计时器、监听器和任务快照一起清理。
      const settle = (answer: AgentInteractionAnswer) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", dismiss);
        this.pending = undefined;
        delete task.interaction;
        onResumed();
        resolve(answer);
      };
      this.pending = { id, settle };
      signal?.addEventListener("abort", dismiss, { once: true });
      emit({
        step: task.steps.at(-1)?.step ?? 0,
        phase: kind === "approval" ? "awaiting_approval" : "awaiting_input",
        summary:
          kind === "approval"
            ? "@lulu:approvalNeeded"
            : "@lulu:agentAwaitingAnswer",
      });
    });
  }

  respond(requestId: string, answer: AgentInteractionAnswer): void {
    const { task, replayGuard, isStopped } = this.context;
    if (
      !task.interaction ||
      !this.pending ||
      this.pending.id !== requestId ||
      task.interaction.id !== requestId ||
      isStopped()
    ) {
      throw new Error("Interaction is no longer pending");
    }
    if (
      !Number.isFinite(Date.parse(task.interaction.expiresAt)) ||
      Date.parse(task.interaction.expiresAt) <= Date.now()
    ) {
      throw new Error("Interaction has expired");
    }
    if (task.interaction.kind === "approval") {
      if (
        !("outcome" in answer) ||
        !["allowed-once", "rejected", "cancelled"].includes(answer.outcome)
      ) {
        throw new Error("Invalid approval answer");
      }
      if (answer.outcome === "allowed-once") {
        // 必须在结算前消费动作，防止同一点击并发通过多个任务。
        replayGuard.verifyAndConsume(answer.userAction);
      }
    } else if (!("answers" in answer) && !("cancelled" in answer)) {
      throw new Error("Invalid question answer");
    }
    this.pending.settle(answer);
  }

  cancelPending(): void {
    const { task } = this.context;
    this.pending?.settle(
      task.interaction?.kind === "approval"
        ? { outcome: "cancelled" }
        : { cancelled: true },
    );
  }
}
