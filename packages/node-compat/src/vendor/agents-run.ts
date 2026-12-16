import { unsupported } from "../host/client.js";

/** App 的语音链路只使用 RealtimeSession。
 *  文本 Runner（runner 子树、sandbox 运行时、会话持久化）只在 `Agent.asTool()`
 *  构建嵌套 agent 工具时才会被用到，宿主里没有该入口。
 *  保留实现会把整条 runner 子树带进包（约 450 KB）。 */
const unavailable = (): never =>
  unsupported("OpenAI Agents 文本 Runner（App 只用 RealtimeSession 实时语音）");

export class Runner {
  constructor() {
    unavailable();
  }
}

export const run = unavailable;
