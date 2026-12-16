import { unsupported } from "../host/client.js";

/** App 只提供「+ 兼容 API」通道，Gemini 由用户自己填兼容端点接入。
 *  这两条原生通道仅由 pi-ai 的协议注册表间接引用，保留实现会带进整份 Google SDK。 */
const unavailable = () =>
  unsupported(
    "Google Gemini 原生通道（请选用「+ 兼容 API」并填写 Gemini 的 OpenAI 兼容端点）",
  );

export const stream = unavailable;
export const streamSimple = unavailable;
