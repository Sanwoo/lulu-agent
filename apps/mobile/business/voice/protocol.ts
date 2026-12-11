import { voicePrompts } from "./prompts.js";
import {
  createDoubaoDuplexV3Protocol,
  createMossLiveProtocol,
  createOpenAiRealtimeProtocol,
  resolveRealtimeProtocol,
} from "@lulu/runtime/voice";
export {
  createDoubaoDuplexV3Protocol,
  createMossLiveProtocol,
  createOpenAiRealtimeProtocol,
};
export type {
  RealtimeProviderId,
  RealtimeProtocolAdapter,
  NormalizedRealtimeEvent,
  RealtimeTurnSemantics,
} from "@lulu/runtime/voice";

/** Builds one protocol adapter for `providerId`, optionally pointed at a custom endpoint. */
export function createVoiceProtocol(config: { providerId?: string; baseUrl?: string } = {}) {
  return resolveRealtimeProtocol({
    ...(config.providerId ? { providerId: config.providerId } : {}),
    ...(config.baseUrl ? { baseUrl: config.baseUrl } : {}),
    instructions: voicePrompts.instructions,
  });
}
