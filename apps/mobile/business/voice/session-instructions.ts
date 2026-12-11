import {
  type ConversationLanguage,
} from "@lulu/runtime/agent/language";
import type { VoiceConversationMessage } from "@lulu/runtime/telemetry";
import { voiceInstructions } from "./prompts.js";
import type { RealtimeProtocolAdapter } from "./protocol.js";
import type { RealtimeItem } from "@openai/agents-realtime";

/** 预览朗读文本：显式预览文案优先，否则按语言给出开场白。 */
export function previewSample(
  previewText: string | undefined,
  language: ConversationLanguage,
): string {
  return (
    previewText?.trim() ||
    (language === "en-US"
      ? "Hi, I am LULU. Let's start chatting."
      : "你好，我是 LULU。我们可以开始聊天了。")
  );
}

export interface LiveInstructionInput {
  purpose: "conversation" | "preview";
  protocol: RealtimeProtocolAdapter;
  previewText?: string;
  language: ConversationLanguage;
  continuingLanguage: boolean;
  history?: VoiceConversationMessage[];
  previousHomeChoices: string;
  pluginContextNote: string;
  turnWaterfallNote: string;
  contextNote: string;
}

/** 每轮系统指令：基础提示、重连历史、家居候选与各层上下文按顺序拼接。 */
export function renderLiveInstructions(input: LiveInstructionInput): string {
  if (input.purpose === "preview") {
    const previewInstructions = input.protocol.renderPreviewInstructions(
      previewSample(input.previewText, input.language),
    );
    if (previewInstructions) return previewInstructions;
  }
  const base = voiceInstructions(input.language, input.continuingLanguage);
  const history = input.history?.length
    ? `[Previous Voice Conversation]\n以下是重连前可见的语音对话，按发生顺序排列。回答历史追问时同时参考这些对话与任务回执，保留日期、时间和数字原文。\n${JSON.stringify(input.history)}`
    : "";
  return [
    base,
    history,
    input.previousHomeChoices,
    input.pluginContextNote,
    input.turnWaterfallNote,
    input.contextNote,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** 过滤主动播报的回显后，把 Realtime 历史收敛为对话消息。 */
export function conversationHistory(history: RealtimeItem[]): VoiceConversationMessage[] {
  const messages: VoiceConversationMessage[] = [];
  let skipPairedVerbatimAssistant = false;
  for (const item of history) {
    if (
      item.type !== "message" ||
      (item.role !== "user" && item.role !== "assistant")
    )
      continue;
    const content = item.content
      .map((part) =>
        "transcript" in part
          ? (part.transcript ?? "")
          : "text" in part
            ? part.text
            : "",
      )
      .join("");
    if (item.role === "user") {
      if (content.startsWith("[Verbatim Announcement]")) {
        skipPairedVerbatimAssistant = true;
        continue;
      }
      skipPairedVerbatimAssistant = false;
    } else if (skipPairedVerbatimAssistant) {
      skipPairedVerbatimAssistant = false;
      continue;
    }
    if (content) messages.push({ role: item.role, content });
  }
  return messages;
}
