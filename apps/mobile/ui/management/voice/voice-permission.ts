import { formatMessage, type MessageKey } from "../../../shared/i18n/messages";
import type { VoiceMicrophonePermission, VoiceState } from "../../../shared/protocol";

// 这些是权限提示/状态文案，权限提示块或主页引导条已经按当前权限展示等价信息；
// 其他错误（例如 audio.permission 抛错产生带 stage/code/detail 的 runtimeWakeStageFailed）必须可见。
const permissionWireMessages = new Set([
  formatMessage("runtimeAllowMicrophoneAccess"),
  formatMessage("runtimeAllowMicrophoneAccessThenRetry"),
  formatMessage("runtimeMicrophoneRequestCancelled"),
  formatMessage("runtimeMicrophonePermissionDenied"),
  formatMessage("runtimeMicrophonePermissionUnknown"),
  formatMessage("runtimeMicrophoneAccessUnavailable"),
]);

export function isVoicePermissionMessage(message: string): boolean {
  return permissionWireMessages.has(message);
}

/** Runtime permission wire messages are hidden while the permission notice block already explains them. */
export function visibleVoiceRuntimeError(
  state: Pick<VoiceState, "error" | "microphonePermission" | "microphonePermissionPending">,
): string {
  if (!state.error) return "";
  const notice = voicePermissionNotice(state.microphonePermission, state.microphonePermissionPending);
  return notice && isVoicePermissionMessage(state.error) ? "" : state.error;
}

export interface VoicePermissionNotice {
  messageKey: MessageKey;
  showDeniedHint: boolean;
  showRequestAction: boolean;
  requestActionDisabled: boolean;
  showSettingsAction: boolean;
}

export function voicePermissionNotice(
  permission: VoiceMicrophonePermission,
  permissionPending = false,
): VoicePermissionNotice | undefined {
  if (permission === "granted") return undefined;
  return {
    messageKey: permission === "unavailable"
      ? "voiceMicUnavailable"
      : permission === "unknown"
        ? "voiceMicPermissionUnknown"
        : "voiceMicPermissionRequired",
    showDeniedHint: permission === "denied",
    showRequestAction: permission === "undetermined" || permission === "cancelled",
    requestActionDisabled: permissionPending,
    showSettingsAction: permission === "denied" || permission === "unknown",
  };
}

export function canRetryVoiceWake(state: VoiceState, hasKey: boolean): boolean {
  return state.phase === "error" && hasKey && !state.wakeNeedsConfiguration
    && state.microphonePermission === "granted";
}

/** 试听只播放预录 PCM 或发送文本，不采集麦克风，因此只依赖语音凭证。 */
export function canPreviewVoice(hasKey: boolean): boolean {
  return hasKey;
}
