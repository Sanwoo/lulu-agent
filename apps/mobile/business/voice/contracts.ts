import type { TraceContext } from "@lulu/runtime/telemetry";
import type { HomeRuntime } from "../home/runtime.js";
import type { ScheduleToolEngine } from "../schedule/tools.js";

/** Result of handing a spoken instruction to the detached background-task lane. */
export type VoiceTaskSubmissionResult =
  | { status: "completed"; taskId: string; answer: string }
  | { status: "running_in_background"; taskId: string; latestSummary: string }
  | {
      status: "waiting_user_confirmation";
      taskId: string;
      interactionKind: "approval" | "question";
      latestSummary: string;
    }
  | { status: "busy"; taskId: string; latestSummary: string }
  | { status: "failed"; taskId?: string; error: string };

export interface VoiceTaskStatusSnapshot {
  taskId: string;
  prompt: string;
  state: "running" | "waiting_user" | "completed" | "failed" | "cancelled";
  latestSummary: string;
  answer?: string;
  error?: string;
}

export interface VoiceTaskBridge {
  submit(
    prompt: string,
    traceContext?: TraceContext,
  ): Promise<VoiceTaskSubmissionResult>;
  inspect(taskId?: string): VoiceTaskStatusSnapshot | null;
  cancel(taskId?: string): Promise<{ cancelled: boolean; taskId?: string }>;
  sendMessage?(
    message: string,
    behavior: "steer" | "followUp",
    taskId?: string,
  ): Promise<{ status: "queued" | "handled"; taskId: string }>;
}

export type VoiceToolSchema = {
  type: "function";
  name: string;
  description: string;
  parameters: {
    type: "object";
    // Realtime accepts scalar JSON Schema fields (enum, minimum, maximum) beyond strings.
    properties: Record<string, Record<string, unknown>>;
    required: string[];
    additionalProperties: false;
  };
};

/** The home operations exposed to a realtime voice conversation. */
export type VoiceHome = Pick<HomeRuntime, "listCapabilities" | "controlCapability">;

/** The schedule and quiet-hours operations exposed to a realtime voice conversation. */
export type VoiceSchedule = ScheduleToolEngine;
