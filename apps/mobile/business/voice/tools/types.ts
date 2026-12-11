import type { TraceContext } from "@lulu/runtime/telemetry";
import type { PluginVoiceTool, ToolCallBailResult } from "../../plugins/core/contracts.js";
import type {
  VoiceHome,
  VoiceSchedule,
  VoiceTaskBridge,
  VoiceToolSchema,
} from "../contracts.js";
import type { VoiceHomeReferences } from "./home.js";
import type { VoiceExpressionHost } from "../expression.js";

export type { VoiceToolSchema } from "../contracts.js";

export interface VoiceToolHost {
  requestTask?(prompt: string, traceContext?: TraceContext): Promise<string>;
  taskBridge?: VoiceTaskBridge;
  home?: { runtime: VoiceHome; references: VoiceHomeReferences };
  expression?: VoiceExpressionHost;
  schedule?: VoiceSchedule;
  toolTraceContext?(callId: string): TraceContext | undefined;
  redactSecrets?(text: string): string;
  sessionId?: string;
  pluginTools?: readonly PluginVoiceTool[];
  evaluateToolCall?(call: {
    toolName: string;
    arguments: Record<string, unknown>;
  }): Promise<(Exclude<ToolCallBailResult, undefined> & { readonly pluginId?: string }) | undefined>;
}
export type VoiceToolContext = VoiceToolHost;
