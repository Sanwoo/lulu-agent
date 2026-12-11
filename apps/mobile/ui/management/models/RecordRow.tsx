/**
 * 模型页的「水平记录行」。
 *
 * 方向 B 把管理页从「两张白卡」改成「一列可枚举的记录」，但**不是所有内容都能压成行**：
 *
 * - 能用：标签—值—状态，内容可枚举（协议、凭证、默认模型、可用模型）。
 * - 不能用：带流程状态的长段落（OAuth 设备码、回调 URL 输入、错误与进度）。
 *   那些必须保持纵向序列，压成表格会让「现在轮到用户做什么」读不出来。
 *
 * 所以这里刻意只做「一行记录」这一种原语，不做能塞任意 children 的万能容器——
 * 那正是会让 OAuth 段落被误压扁的入口。
 */

import { StyleSheet, Text, View } from "react-native";
import type { TokenResolver } from "../../face/face-drawing";
import { MONO_FONT } from "../../font";
import { RADIUS } from "../../radius";

/** 一行记录：标签 / 值 / 可选状态，三列对齐，行高 44。 */
export function RecordRow({ label, value, status, tone, token, mono }: {
  label: string; value: string; status?: string;
  /** 状态的语义色，不给就用 `muted-foreground`。 */
  tone?: "verified" | "warning" | "accent" | "muted";
  token: TokenResolver;
  /** 值是否用等宽字体（端点、模型 ID、设备码）。 */
  mono?: boolean;
}) {
  // 绿色 / 琥珀色在浅色主题上作为 12pt 正文只有 ~2.9:1。语义色留给圆点，
  // 文字用 `muted-foreground`；只有需要用户处理的 accent 状态仍用陶土橙（4.93:1）。
  const dot = tone === "verified" ? token("verified") : tone === "warning" ? token("warning")
    : tone === "accent" ? token("accent-warm") : null;
  return (
    <View style={[styles.row, { borderColor: token("border") }]}>
      <Text style={[styles.label, { color: token("muted-foreground") }]} numberOfLines={1}>{label}</Text>
      <Text numberOfLines={1} style={[styles.value, mono && styles.mono, { color: token("foreground") }]}>{value}</Text>
      {status ? <View style={styles.statusWrap}>
        {dot ? <View style={[styles.statusDot, { backgroundColor: dot }]} /> : null}
        <Text numberOfLines={1} style={[styles.status, { color: token("muted-foreground") }]}>{status}</Text>
      </View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  // 标签列要能放下最长的「Default model」/「默认模型」。88dp 会把英文截成
  // `Default m...`，收到 120dp 正好够，值的空间仍然充足。
  label: { width: 120, fontSize: 12, letterSpacing: 0 },
  value: { flex: 1, fontSize: 15 },
  mono: { fontSize: 13, fontFamily: MONO_FONT },
  statusWrap: { flexDirection: "row", alignItems: "center", gap: 8 },
  statusDot: { width: 6, height: 6, borderRadius: RADIUS.pill },
  status: { fontSize: 12 },
});
