import { FACE_EXPRESSION_IDS } from "@lulu/runtime/face";
import type { VoiceExpressionHost } from "../expression.js";
import type { VoiceToolSchema } from "./types.js";

/** Realtime tools are strict JSON Schema; the autonomous set is enforced in the overlay. */
const schema: VoiceToolSchema = {
  type: "function",
  name: "set_lulu_expression",
  description:
    `展示 LULU 的屏幕表情。用户明确要求表情（如笑、眨眼、好奇、晚安）时用 intent="explicit"，可带 duration_ms（1000–15000，默认 4000）。情绪合适时可自主选择 intent="autonomous"，默认 2500ms，仅在当前没有明确表情时生效。只改变屏幕表现，不控制麦克风、对话或设备。可用 ID：${FACE_EXPRESSION_IDS.join("、")}。`,
  parameters: {
    type: "object",
    properties: {
      expression: { type: "string", enum: [...FACE_EXPRESSION_IDS] },
      intent: { type: "string", enum: ["explicit", "autonomous"] },
      duration_ms: { type: "integer", minimum: 1_000, maximum: 15_000 },
    },
    required: ["expression", "intent"],
    additionalProperties: false,
  },
};

export function createVoiceExpressionTool(host: VoiceExpressionHost) {
  return {
    schema,
    async execute(args: Record<string, unknown>) {
      return host.set(args as unknown as Parameters<VoiceExpressionHost["set"]>[0]);
    },
  } as const;
}
