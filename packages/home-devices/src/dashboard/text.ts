export type HomeLang = "zh-CN" | "en-US";

/** 最小文案选择器：中文分支保持既有逐字输出，英文分支返回设备口语短句。 */
export function text(lang: HomeLang, zh: string, en: string): string {
  return lang === "zh-CN" ? zh : en;
}
