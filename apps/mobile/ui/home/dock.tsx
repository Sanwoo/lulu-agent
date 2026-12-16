import { Canvas, Path } from "@shopify/react-native-skia";
import { Pressable, Text, TextInput, View } from "react-native";
import type { Labels } from "../../shared/i18n/catalog";
import type { TokenResolver } from "../face/face-drawing";
import { DOCK_HEIGHT } from "../stage/window-layout";
import { arrowPath, exitPath, gearPath, micPath, stopPath } from "./conversation-paths";
import { styles } from "./conversation-styles";
import { WakeBars } from "./stage-controls";

/**
 * 底部通栏输入槽。
 *
 * 一条 76pt 高的横条承载全部日常入口，取代原来「右上三圆钮 + 底部居中胶囊」：
 * 左端是设置、中间是输入、右端仅在 LIVE 会话进行中显示结束/打断控制（有任务时变成停止）。
 * 待机不提供手动开启语音的入口。每个可点元素都撑到 44×44，圆钮画 34 但热区 44。
 */
export function Dock({ compose, draft, runningTask, pending, live, speaking, hasVoice, token, labels, inset,
  onToggleCompose, onDraft, onSend, onFollowUp, onCloseCompose, onVoice, onStop, canStop, onSettings }: {
  compose: boolean; draft: string; runningTask?: string; pending: boolean; live: boolean; speaking: boolean; hasVoice: boolean;
  token: TokenResolver; labels: Labels; inset: number;
  onToggleCompose: () => void; onDraft: (value: string) => void; onSend: () => void; onFollowUp: () => void; onCloseCompose: () => void;
  onVoice: () => void; onStop: () => void; canStop: boolean; onSettings: () => void;
}) {
  const foreground = token("stage-fg");
  const muted = token("stage-muted");
  const accent = token("accent-warm");
  const accentInk = token("accent-warm-foreground");
  return (
    <View style={[styles.dock, { height: DOCK_HEIGHT, paddingHorizontal: inset }]}>
      {/* testID 是验收契约；B 的齿轮现在进入设置页，模型/连接从竖轨进入。 */}
      <Pressable testID="connection-settings" accessibilityRole="button" accessibilityLabel={labels.openConnectionsAndSettings}
        onPress={onSettings} style={({ pressed }) => [styles.dockIcon, pressed && styles.pressed]}>
        <Canvas style={styles.icon} pointerEvents="none">
          <Path path={gearPath} color={muted} strokeWidth={1.6} style="stroke" strokeCap="round" strokeJoin="round" />
        </Canvas>
      </Pressable>
      {compose ? (
        <>
          <TextInput testID="message-input" style={[styles.dockInput, { color: foreground }]}
            accessibilityLabel={labels.sendAMessageToLulu} autoFocus autoCorrect={false} autoCapitalize="none" disableFullscreenUI
            keyboardAppearance="dark"
            value={draft} onChangeText={onDraft} maxLength={8192} returnKeyType="send" blurOnSubmit={false}
            onSubmitEditing={onSend} placeholder={labels.windowTypeOrSpeak} placeholderTextColor={muted} />
          {runningTask ? <Pressable testID="follow-up-message" accessibilityRole="button"
            accessibilityLabel={labels.followUp} disabled={!draft.trim()}
            onPress={onFollowUp} style={[styles.dockText, { opacity: draft.trim() ? 1 : 0.4 }]}>
            <Text style={{ color: muted, fontSize: 13 }}>{labels.followUp}</Text>
          </Pressable> : null}
          {canStop ? <Pressable testID="stop-task" accessibilityRole="button" accessibilityLabel={labels.stopTheCurrentTask}
            onPress={onStop} style={[styles.dockAction, styles.dockGhost, { borderColor: token("stage-pill-border") }]}>
            <Canvas style={styles.dockGlyph} pointerEvents="none"><Path path={stopPath} color={foreground} strokeWidth={1.8} style="stroke" strokeCap="round" /></Canvas>
          </Pressable> : null}
          <Pressable testID="close-compose" accessibilityRole="button" accessibilityLabel={labels.close}
            onPress={onCloseCompose} style={[styles.dockAction, styles.dockGhost, { borderColor: token("stage-pill-border") }]}>
            <Canvas style={styles.dockGlyph} pointerEvents="none"><Path path={exitPath} color={muted} strokeWidth={1.8} style="stroke" strokeCap="round" /></Canvas>
          </Pressable>
          <Pressable testID="send-message" accessibilityRole="button" accessibilityLabel={labels.send}
            disabled={!draft.trim() || (pending && !runningTask)} onPress={onSend}
            style={[styles.dockAction, { backgroundColor: accent, opacity: draft.trim() && !(pending && !runningTask) ? 1 : 0.42 }]}>
            <Canvas style={styles.dockGlyph} pointerEvents="none"><Path path={arrowPath} color={accentInk} strokeWidth={1.8} style="stroke" strokeCap="round" strokeJoin="round" /></Canvas>
          </Pressable>
        </>
      ) : (
        <Pressable testID="compose" accessibilityRole="button" accessibilityLabel={labels.sendAMessageToLulu}
          accessibilityState={{ selected: compose }} onPress={onToggleCompose}
          style={({ pressed }) => [styles.dockInputArea, pressed && styles.pressed]}>
          <Text numberOfLines={1} style={[styles.dockHint, { color: muted }]}>{labels.windowTypeOrSpeak}</Text>
        </Pressable>
      )}
      {!compose && hasVoice ? <WakeBars token={token} live={live} /> : null}
      {!compose ? (
        canStop ? (
          <Pressable testID="stop-task" accessibilityRole="button" accessibilityLabel={labels.stopTheCurrentTask}
            onPress={onStop} style={[styles.dockAction, { backgroundColor: accent }]}>
            <Canvas style={styles.dockGlyph} pointerEvents="none"><Path path={stopPath} color={accentInk} strokeWidth={1.8} style="stroke" strokeCap="round" /></Canvas>
          </Pressable>
        ) : hasVoice && live ? (
          <Pressable testID="live-voice" accessibilityRole="button"
            accessibilityLabel={speaking ? labels.interruptPlayback : labels.endLiveVoice}
            accessibilityState={{ selected: live }} onPress={onVoice}
            style={({ pressed }) => [styles.dockAction, { backgroundColor: accent, opacity: pressed ? 0.78 : 1 }]}>
            <Canvas style={styles.dockGlyph} pointerEvents="none"><Path path={micPath} color={accentInk} strokeWidth={1.8} style="stroke" strokeCap="round" strokeJoin="round" /></Canvas>
          </Pressable>
        ) : null
      ) : null}
    </View>
  );
}
