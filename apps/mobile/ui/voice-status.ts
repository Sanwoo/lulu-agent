import type { Labels } from "../shared/i18n/catalog";
import type { VoiceView } from "../shared/protocol";

export function voiceIsLive(state: VoiceView["state"]): boolean {
  return state.phase === "connecting" || state.phase === "listening" || state.phase === "speaking";
}

export function voiceStatus(state: VoiceView["state"], labels: Labels): string {
  switch (state.phase) {
    case "connecting": return labels.connectingLive;
    case "listening": return state.muted ? labels.muted : labels.listening;
    case "speaking": return labels.speaking;
    case "permission": return labels.waitingForMicrophoneAccess;
    case "error": return labels.connectionError;
    case "standby": return labels.standbyListeningForHeyLulu;
    default: return labels.standbyMicrophoneOff;
  }
}
