import type { AppLocale } from "../../shared/i18n/messages.js";
import type { Vault } from "../vault.js";
import type {
  AiTurnDraft,
  PluginVoiceTool,
  ToolCallBailResult,
  UserTurnBailResult,
} from "../plugins/core/contracts.js";
import type { RealtimeProtocolAdapter } from "./protocol.js";
import type {
  LangfuseTracer,
  TraceContext,
  VoiceConversationMessage,
  VoiceSessionFailure,
} from "@lulu/runtime/telemetry";
import type { VoiceState } from "../../shared/protocol/voice.js";
import type {
  VoiceHome,
  VoiceSchedule,
  VoiceTaskBridge,
} from "./contracts.js";
import type { VoiceExpressionHost } from "./expression.js";

export type { VoiceState } from "../../shared/protocol/voice.js";
export type {
  VoiceHome,
  VoiceSchedule,
  VoiceTaskBridge,
  VoiceTaskStatusSnapshot,
  VoiceTaskSubmissionResult,
  VoiceToolSchema,
} from "./contracts.js";

export interface VoiceAudioPort {
  requestPermission(): string;
  start(capture: boolean): void;
  beginWake(): number;
  startWake(ticket: number, resumeFocus?: boolean): Promise<boolean>;
  stop(): void;
  enqueue(pcm: Uint8Array, rate: number): void;
  clearPlayback(): void;
  setMuted(muted: boolean): void;
  setCaptureMode(mode: string): void;
  playReadyCue(): void;
  drainCapture(): Array<{
    pcm: Uint8Array;
    timestampMs: number;
    sampleRate: number;
  }>;
  status(): {
    state: string;
    permission: string;
    error: string;
    errorCode?: string;
    wakeFocus?: string;
    queuedPlaybackMs: number;
    captureMode: string;
    wakeWord: string;
    kwsReady: boolean;
  };
}

export interface VoiceSocket {
  readonly closeCode?: number | null;
  readonly closeReason?: string | null;
  read(): Promise<string | Uint8Array | null>;
  write(value: string | Uint8Array): Promise<void>;
  close(): Promise<void>;
  finalizeSession?(reason?: string, failure?: VoiceSessionFailure): void;
  getToolTraceContext?(callId: string): TraceContext | undefined;
  setResponseTraceContext?(context?: TraceContext): void;
}

export interface VoiceProactiveNotice {
  id: string;
  taskId?: string;
  traceContext?: TraceContext;
  spokenText: string;
  contextNote?: string;
  delivery?: "when_idle" | "interrupt";
  readonly verbatim?: boolean;
  readonly respectQuietHours?: boolean;
  onResult?: (result: { readonly completed: boolean; readonly interruptedReason?: string }) => void;
}

export interface VoiceRuntimeOptions {
  home?: () => VoiceHome | undefined;
  expression?: VoiceExpressionHost;
  schedule?: () => VoiceSchedule | undefined;
  isQuietHoursNow?: () => boolean;
  vault: Vault;
  /** Shared logical conversation used by the backend task runtime. */
  conversationId?: () => string;
  /** Restores and persists the visible voice turns across process restarts. */
  conversationStore?: {
    load(conversationId: string): VoiceConversationMessage[];
    save(conversationId: string, messages: readonly VoiceConversationMessage[]): void;
    retainOnly?(conversationId: string): void;
  };
  defaultLanguage?: () => AppLocale;
  audio: VoiceAudioPort;
  canAutoStandby?: () => boolean;
  /** Prerecorded 16 kHz mono PCM input for a real preview turn; never microphone capture. */
  previewInput?: () => Promise<Uint8Array>;
  connect: (
    url: string,
    options: { headers: Record<string, string>; signal?: AbortSignal },
  ) => Promise<VoiceSocket>;
  onState: (state: VoiceState) => void;
  onAudioLevel?: (level: number) => void;
  /** Keeps backend conversation context warm when a user finishes speaking. */
  onConversationActivity?: () => void;
  /** Legacy synchronous task callback retained for backward compatibility. */
  requestTask?: (prompt: string, traceContext?: TraceContext) => Promise<string>;
  /** Detached task bridge acknowledging submissions before execution finishes. */
  taskBridge?: VoiceTaskBridge;
  redactSecrets?: (text: string) => string;
  /** Legacy cancellation hook retained for backward compatibility. */
  cancelTask?: () => void;
  protocol?: RealtimeProtocolAdapter;
  tracer?: LangfuseTracer;
  initialPluginContext?: () => string;
  pluginVoiceTools?: () => readonly PluginVoiceTool[];
  evaluateVoiceToolCall?: (call: {
    toolName: string;
    arguments: Record<string, unknown>;
  }) => Promise<(Exclude<ToolCallBailResult, undefined> & { readonly pluginId?: string }) | undefined>;
  evaluateVoiceUserTurn?: (
    text: string,
  ) => Promise<(Exclude<UserTurnBailResult, undefined> & { readonly pluginId?: string }) | undefined>;
  assembleVoiceTurn?: (text: string) => Promise<AiTurnDraft>;
}
