import type { AppLocale } from "../i18n/messages";
import type { UserActionRef } from "@lulu/contracts";
import type {
  AgentInteractionAnswer,
  AgentShellOutput,
  AgentStepEvent,
} from "@lulu/runtime/agent";
import type { RuntimeFailure } from "./failures";

export interface ShellPreview {
  taskId: string;
  callId: string;
  command: string;
  text: string;
  status: string;
}

export interface ForegroundTaskView {
  pending: boolean;
  requestId?: string;
  taskId?: string;
  status: string;
  reply: string;
  failure?: RuntimeFailure;
  interaction?: NonNullable<AgentStepEvent["interaction"]> & { taskId: string; arrivedAt: number };
  shell?: ShellPreview;
}

export type AgentCommand =
  | { type: "agent.send"; prompt: string; language: AppLocale; action: UserActionRef }
  | { type: "agent.stop"; requestId: string }
  | { type: "agent.message"; taskId: string; message: string; behavior: "steer" | "followUp"; action: UserActionRef }
  | { type: "agent.respond"; taskId: string; interactionId: string; answer: AgentInteractionAnswer }
  | { type: "agent.newConversation"; action: UserActionRef }
  | { type: "agent.adoptConversation"; sessionId: string; action: UserActionRef };

export type AgentEvent =
  | { type: "agent.state"; state: ForegroundTaskView }
  | { type: "agent.shell"; output: AgentShellOutput; preview: ShellPreview };
