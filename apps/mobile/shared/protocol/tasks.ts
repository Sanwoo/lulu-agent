import type { AgentTask, AgentRunResult } from "@lulu/runtime/agent";
import type { TraceObservation } from "@lulu/runtime/telemetry";

export interface TaskHistoryItem {
  id: string;
  prompt: string;
  state: string;
  updatedAt: string;
  voiceToolName?: string;
}

export interface TaskHistoryPage {
  total: number;
  offset: number;
  items: TaskHistoryItem[];
}

export interface TaskHomeActionEvidence {
  requestId: string;
  // 旧版本可能在命令解析失败时留下 null；新记录始终带 command。
  command: { entity_id?: string; service?: string; [key: string]: unknown } | null;
  status?: string;
  [key: string]: unknown;
}

export type TaskDetails =
  | (AgentTask & {
      homeActions: TaskHomeActionEvidence[];
      observations: TraceObservation[];
    })
  | {
      id: string;
      voiceToolName: string;
      prompt: string;
      state: string;
      createdAt: string;
      updatedAt: string;
      trace?: { traceId: string; spanId: string };
      error?: string;
      voiceToolCall: { input: unknown; output: unknown };
      sessionId: string;
      steps: [];
      homeActions: [];
      observations: TraceObservation[];
    };

export type TaskCommand =
  | { type: "tasks.page"; offset: number }
  | { type: "tasks.details"; taskId: string };

export type TaskEvent = { type: "tasks.activity"; historyChanged: boolean };

export type { AgentRunResult };
