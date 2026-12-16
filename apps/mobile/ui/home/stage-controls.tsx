import { Pressable, Text, View } from "react-native";
import type { VoiceView } from "../../shared/protocol";
import type { TokenResolver } from "../face/face-drawing";
import { voiceIsLive } from "../voice-status";
import { wakeWaveRatios } from "./conversation-paths";
import { styles } from "./conversation-styles";
import { useVoiceLevel } from "../voice-level";

export function StageButton({ action, disabled, label, testID, token, primary }: {
  action: () => void; disabled?: boolean; label: string; testID?: string; token: TokenResolver; primary?: boolean;
}) {
  return (
    <Pressable testID={testID} accessibilityRole="button" disabled={disabled} onPress={action}
      style={[styles.textButton, { opacity: disabled ? 0.45 : 1, borderColor: token("stage-pill-border"),
        backgroundColor: token(primary ? "eye-core" : "stage-pill-bg") }]}>
      <Text style={{ color: token(primary ? "stage-bg" : "stage-pill-fg"), fontSize: 14, fontWeight: "500" }}>{label}</Text>
    </Pressable>
  );
}

export function LiveVoiceButton({ voice, motion, token, label, action }: {
  voice: VoiceView; motion: boolean; token: TokenResolver; label: string; action: () => void;
}) {
  const { phase, muted } = voice.state;
  const level = useVoiceLevel();
  const live = voiceIsLive(voice.state);
  if (!live) return null;
  const listening = phase === "listening";
  const speaking = phase === "speaking";
  const connecting = phase === "connecting";
  const animated = (listening && !muted) || speaking;
  const energy = motion && animated ? Math.max(0, Math.min(1, level)) : 0;
  const height = (base: number, boost: number) => listening && muted ? 4 : Math.min(18, Math.round(base + energy * boost));
  const heights = connecting ? [6, 6, 6] : speaking ? [height(8, 7), 8, height(8, 7)]
    : listening ? [height(8, 5), height(16, 2), height(12, 6), height(8, 5)] : [6, 12, 6];
  const color = token(connecting ? "warning" : animated ? "verified" : listening ? "stage-muted" : "eye-core");
  return <Pressable testID="live-voice" accessibilityRole="button" accessibilityLabel={label}
    accessibilityState={{ selected: live }} onPress={action} style={({ pressed }) => [styles.button, pressed && styles.pressed, {
      backgroundColor: token(animated ? "live-active-bg" : "stage-pill-bg"),
      borderColor: token(connecting ? "warning" : animated ? "verified" : "stage-pill-border"),
    }]}>
    <View pointerEvents="none" style={styles.voiceBars}>
      {heights.map((height, index) => <View key={index} style={[styles.voiceBar, { height, backgroundColor: color,
        width: connecting ? 6 : speaking && index === 1 ? 8 : 2.5 }]} />)}
    </View>
  </Pressable>;
}

export function WakeWave({ color }: { color: string }) {
  return <View pointerEvents="none" style={[styles.voiceBars, styles.wakeWave]}>
    {wakeWaveRatios.map((ratio, index) => <View key={index} style={[styles.voiceBar, {
      width: 2.5, height: Math.max(4, Math.round(24 * ratio)), backgroundColor: color,
    }]} />)}
  </View>;
}

export function WakeBars({ token, live }: { token: TokenResolver; live: boolean }) {
  return <View pointerEvents="none" style={styles.dockBars}>
    {[0.34, 0.62, 1, 0.74, 0.42].map((ratio, index) => (
      <View key={index} style={[styles.dockBar, { height: Math.max(4, Math.round(18 * ratio)),
        backgroundColor: token(live ? "verified" : "stage-fg"), opacity: live ? 0.9 : 0.28 }]} />
    ))}
  </View>;
}
