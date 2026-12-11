import { Platform, type TextStyle } from "react-native";

/**
 * 等宽字体。
 *
 * 只用于端点、模型 ID、设备码、命令回执这类「必须逐字符对齐」的内容，
 * 不用在普通界面文案上（`DESIGN.md` §4.2）。
 */
export const MONO_FONT = Platform.OS === "ios" ? "Menlo" : "monospace";

/**
 * 需要原位变化的数字：计数、时间、容量、环境指标。
 *
 * 和等宽字体分开：这些数字仍用界面字体，只让每个数字占同一宽度；
 * 数字变化时不推动相邻文字，也不把普通文案变宽。
 */
export const TABULAR_NUMBERS: TextStyle = { fontVariant: ["tabular-nums"] };

/**
 * 反复出现的排印组合（`DESIGN.md` §4.2 的字号六档）。
 *
 * 只在整段组合完全一致时展开；单个 `fontSize` 仍写在各自的样式里，
 * 避免把所有字号都变成间接引用。
 */
export const TEXT = {
  body: { fontSize: 15, lineHeight: 22 },
  sectionTitle: { fontSize: 19, fontWeight: "500" },
} as const satisfies Record<string, TextStyle>;
