import type { AppLocale } from "../i18n/messages";
import type { UserActionRef } from "@lulu/contracts";

export interface VoiceConfigurationSnapshot {
  hasKey: boolean;
  keyHint?: string;
  providerId: string;
  providerLabel: string;
  voiceId: string;
  /** Custom WebSocket endpoint override for this provider; `""` means the built-in default. */
  endpoint: string;
  /** The provider's official endpoint, shown as the placeholder when no override exists. */
  defaultEndpoint: string;
  configuredProviders: Record<string, boolean>;
}

export type VoiceMicrophonePermission =
  | "granted"
  | "denied"
  | "undetermined"
  | "cancelled"
  | "unavailable"
  | "unknown";

export interface VoiceState {
  phase: "idle" | "standby" | "permission" | "connecting" | "listening" | "speaking" | "error";
  muted: boolean;
  microphonePermission: VoiceMicrophonePermission;
  microphonePermissionPending: boolean;
  wakeNeedsConfiguration?: boolean;
  transcript: string;
  userTranscript?: string;
  purpose?: "conversation" | "preview";
  activeVoiceId?: string;
  error: string;
}

export interface VoiceView {
  state: VoiceState;
  configuration: VoiceConfigurationSnapshot;
}

export type VoiceControl =
  | { type: "retryWake" | "end" | "interrupt" | "clear" }
  | { type: "preview"; voiceId: string }
  | { type: "provider" | "apiKey" | "voiceId" | "endpoint"; value: string }
  | { type: "mute"; enabled: boolean };

export type VoiceCommand =
  | { type: "voice.presence"; space: "face" | "voice" | "other"; language: AppLocale }
  | { type: "voice.control"; input: VoiceControl; action: UserActionRef };

export type VoiceEvent =
  | { type: "voice.state"; view: VoiceView }
  // 电平以 50Hz 采得，但只有 waveform 需要；单发一个数值避免整份快照随每个节拍广播。
  | { type: "voice.level"; level: number };
