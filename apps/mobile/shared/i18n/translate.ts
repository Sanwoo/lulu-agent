import { en, zh } from "./catalog";
import { extraEn, extraZh } from "./extra-catalog";
import { pluginsEn, pluginsZh } from "./plugins-catalog";
import { runtimeEn, runtimeZh } from "./runtime-catalog";
import { MESSAGE_PREFIX, parseMessage, type AppLocale } from "./messages";

/**
 * 所有目录共享同一命名空间：键在哪个文件里定义不影响查找。
 *
 * 旧链路里部分运行时消息不带 `@lulu:` 前缀、直接以键出现，因此未加前缀的文本
 * 只有在确实是某个目录的键时才翻译，其余一律原样返回。
 */
const catalogIds = new Set<string>([
  ...Object.keys(zh),
  ...Object.keys(runtimeZh),
  ...Object.keys(extraZh),
  ...Object.keys(pluginsZh),
]);

const dictionaries: Record<AppLocale, Record<string, string>> = {
  "en-US": { ...en, ...runtimeEn, ...extraEn, ...pluginsEn },
  "zh-CN": { ...zh, ...runtimeZh, ...extraZh, ...pluginsZh },
};

const PLACEHOLDER = /{{\s*([^} ]+)\s*}}/g;

/** 把 `@lulu:key|{params}` 或裸键解析成当前语言的文案；未知键保留原文。 */
export function createUiTranslator(locale: AppLocale): (text: string) => string {
  const dictionary = dictionaries[locale];
  return (text: string) => {
    const prefixed = text.startsWith(MESSAGE_PREFIX);
    if (!prefixed && !catalogIds.has(text)) return text;
    // 未加前缀时 text 本身就是目录键，不需要再经过一次序列化往返。
    const { id, parameters } = prefixed ? parseMessage(text) : { id: text, parameters: undefined };
    const message = dictionary[id];
    if (!message || !parameters) return message ?? text;
    return message.replace(PLACEHOLDER, (marker, key: string) => String(parameters[key] ?? marker));
  };
}
