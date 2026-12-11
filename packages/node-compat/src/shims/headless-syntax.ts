/** 语法高亮只产出终端 ANSI 字符串。
 *  App 的文本经 QuickJS 交给 React Native 渲染，从不走 pi 的终端渲染器，
 *  因此保留实现只会把 highlight.js 与它的语言语法表打进包。 */
export function loadAllHighlightLanguages(): void {}

export function renderHighlightedHtml(html: string): string {
  return html;
}

export function highlight(code: string): string {
  return code;
}

export function supportsLanguage(): boolean {
  return false;
}

export function getHighlightLanguageCount(): number {
  return 0;
}
