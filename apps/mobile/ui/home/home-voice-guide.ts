import type { VoiceControl, VoiceView } from "../../shared/protocol";
import { formatMessage } from "../../shared/i18n/messages";
import { voiceIsLive } from "../voice-status";
import { isVoicePermissionMessage } from "../management/voice/voice-permission";

export function wakeGuideText(voice: VoiceView, translate: (message: string) => string): string {
  if (!voice.configuration.hasKey) {
    // 凭证损坏等启动错误要直接展示真实原因，同时保留可点击引导进入语音页修复，而不是折叠成普通的“去配置 Key”提示。
    return voice.state.error ? translate(voice.state.error) : translate(formatMessage("wakeGuideConfigureVoice"));
  }
  switch (voice.state.microphonePermission) {
    case "granted":
      return translate(formatMessage("wakeGuideActive"));
    case "denied":
      return translate(formatMessage("runtimeMicrophonePermissionDenied"));
    case "cancelled":
      return translate(formatMessage("runtimeMicrophoneRequestCancelled"));
    case "unavailable":
      return translate(formatMessage("voiceMicUnavailable"));
    case "unknown":
      return translate(formatMessage("voiceMicPermissionUnknown"));
    default:
      return translate(formatMessage("wakeGuideMicrophonePermission"));
  }
}

export function liveVoiceControlType(voice: VoiceView | null): Extract<VoiceControl["type"], "interrupt" | "end"> | undefined {
  if (!voice || !voiceIsLive(voice.state)) return undefined;
  return voice.state.phase === "speaking" ? "interrupt" : "end";
}

export function shouldWakeGuideOpenVoice(voice: VoiceView): boolean {
  return !voice.configuration.hasKey || voice.state.microphonePermission !== "granted";
}

export function resolveHomeVoiceGuide(input: {
  voice: VoiceView | null;
  wakeGuideDismissed: boolean;
  compose: boolean;
  hideDock: boolean;
  error: string;
  taskResponse: string;
  translate: (message: string) => string;
}): { live: boolean; guideWillRender: boolean; voiceReply: string } {
  const { voice, wakeGuideDismissed, compose, hideDock, error, taskResponse, translate } = input;
  const live = Boolean(voice && voiceIsLive(voice.state));
  const guideBase = Boolean(voice && wakeGuideDismissed === false && !compose && !live && !hideDock);
  const guideNeedsAttention = Boolean(voice &&
    (!voice.configuration.hasKey || voice.state.microphonePermission !== "granted"));
  const hiddenVoiceFailure = Boolean(
    voice && voice.configuration.hasKey && voice.state.error &&
    !isVoicePermissionMessage(voice.state.error),
  );
  // 只有引导条确实会展示时才用引导提示替代底层错误；引导被关闭、权限等待之外的失败或让位给其他内容时必须显示真实错误。
  const guideWillRender = guideBase && !error && !taskResponse && !hiddenVoiceFailure
    && (guideNeedsAttention || !voice?.state.error);
  const voiceReply = voice?.state.error && !guideWillRender
    ? translate(voice.state.error)
    : live ? voice?.state.transcript ?? "" : "";
  return { live, guideWillRender, voiceReply };
}
