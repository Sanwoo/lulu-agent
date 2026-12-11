import { Pressable, Text, View } from "react-native";
import type { AppLocale } from "../../shared/i18n/messages";
import type { Labels } from "../../shared/i18n/catalog";
import type { TokenResolver } from "../face/face-drawing";
import { styles } from "./conversation-styles";
import { WakeWave } from "./stage-controls";

/**
 * 右半屏的此刻。
 *
 * 从上到下：时钟、日期、一道 hairline、状态与细节、一道 hairline、上次事项。
 * 首次使用时「先说话」的引导放在最底部，接在「上次」后面，因为那时它才是正文。
 */
export function InfoPanel({ token, clock, date, status, detail, last, labels, wakeGuide }: {
  token: TokenResolver; clock: string; date: string; status: string; detail: string;
  last?: string; labels: Labels;
  wakeGuide?: { testID: string; onPress: () => void; label: string; text: string };
}) {
  const hairline = token("stage-window-hairline");
  return (
    <View testID="window-info" pointerEvents="box-none" style={styles.info}>
      <Text style={[styles.clock, { color: token("stage-fg") }]}>{clock}</Text>
      <Text style={[styles.date, { color: token("stage-muted") }]} numberOfLines={1}>{date}</Text>
      <View style={[styles.rule, { backgroundColor: hairline }]} />
      <Text numberOfLines={1} style={[styles.statusLine, { color: token("stage-fg") }]}>{status}</Text>
      <Text numberOfLines={1} style={[styles.statusDetail, { color: token("stage-muted") }]}>{detail}</Text>
      <View style={[styles.rule, { backgroundColor: hairline }]} />
      <View style={styles.lastRow}>
        <Text style={[styles.lastTag, { color: token("stage-muted") }]}>{labels.windowLastTime}</Text>
        <Text numberOfLines={1} style={[styles.lastText, { color: token("stage-muted") }]}>{last ?? labels.windowNothingYet}</Text>
      </View>
      {wakeGuide ? (
        <Pressable testID={wakeGuide.testID} accessibilityRole="button" accessibilityLabel={wakeGuide.label}
          onPress={wakeGuide.onPress} style={({ pressed }) => [styles.infoGuide, pressed && styles.pressed]}>
          <WakeWave color={token("eye-core")} />
          <Text numberOfLines={1} style={[styles.infoGuideText, { color: token("stage-muted") }]}>{wakeGuide.text}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export function formatClock(date: Date): string {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

export function formatDate(date: Date, language: AppLocale): string {
  if (language === "zh-CN") return `周${"日一二三四五六"[date.getDay()]} · ${date.getMonth() + 1} 月 ${date.getDate()} 日`;
  return date.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}
