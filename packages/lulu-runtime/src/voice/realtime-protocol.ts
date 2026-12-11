import { Buffer } from "node:buffer";

export type RealtimeProviderId = "doubao" | "openai" | "moss" | (string & {});

/** Official endpoints used when the user has not saved an override for the provider. */
export const DEFAULT_VOICE_ENDPOINTS = {
  doubao: "wss://openspeech.bytedance.com/api/v3/duplex/realtime/dialogue",
  moss: "wss://api.mosi.cn/v1/realtime",
  openai: "wss://api.openai.com/v1/realtime",
} as const;

/** Resolves provider aliases the same way `resolveRealtimeProtocol` does. */
export function defaultVoiceEndpoint(providerId?: string): string {
  if (providerId === "moss" || providerId === "moss-live") return DEFAULT_VOICE_ENDPOINTS.moss;
  return providerId && providerId !== "doubao"
    ? DEFAULT_VOICE_ENDPOINTS.openai
    : DEFAULT_VOICE_ENDPOINTS.doubao;
}
export type VoiceToolSchema = { type: "function"; name: string; description: string; parameters: Record<string, unknown> };
export type RealtimeInterruptContext = {
  trigger: "manual" | "server_vad";
  responseId?: string;
  turnId?: string;
  responseInProgress: boolean;
  cancelEventId?: string;
  playback?: { itemId: string; contentIndex: number; playedMs: number };
};
/** 各 provider 对打断、工具续答和试听结束的定义不同；状态机只消费这些语义，不按事件名猜。 */
export interface RealtimeTurnSemantics {
  userSpeechInterruptsPlayback: boolean;
  interrupt: {
    afterResponseDone: "drain-locally" | "send-to-provider";
    cancel: "any-trigger" | "manual-while-generating" | "never";
    discard: "always" | "when-cancel-sent" | "while-awaiting-run";
    cancelEventId: boolean;
    /** Provider terminal events or the locally observed audio boundary settles a cancel. */
    settle: "provider-event" | "audio-boundary";
    playbackReceipts: boolean;
  };
  proactiveSpeechTranscript: "on-commit" | "provider";
  readyMicState: "when-muted" | "always";
  audioStartedEstablishesResponse: boolean;
  tools: {
    continuation: "provider" | "after-output" | "after-acknowledgement";
    batches: "single" | "acknowledged";
  };
  previewInput: "generated" | "prerecorded";
  /** Which signal proves a preview turn finished. */
  previewCompletion: "playback-drained" | "provider-terminal";
}
export type NormalizedRealtimeEvent =
  | { kind: "session_attached"; sessionId?: string; followUpMessages: Record<string, unknown>[] }
  | { kind: "session_ready"; sessionId?: string }
  | { kind: "user_speech_started" }
  | { kind: "user_transcription_started" }
  /** The latest full user transcript, including recognition revisions. */
  | { kind: "user_transcription_update"; text: string; itemId?: string }
  | { kind: "user_speech_stopped"; transcript?: string; itemId?: string; transcriptionFinal?: boolean }
  | { kind: "user_transcription_failed"; message?: string; itemId?: string }
  | { kind: "response_started"; responseId: string; turnId?: string }
  | { kind: "audio_started"; responseId: string; turnId?: string; itemId?: string; contentIndex?: number }
  | {
      kind: "audio_delta";
      responseId: string;
      turnId?: string;
      chunkId?: string;
      durationMs?: number;
      pcmBase64: string;
      pcmBytes?: Uint8Array;
      itemId?: string;
      contentIndex?: number;
    }
  | { kind: "audio_done"; responseId: string; turnId?: string; itemId?: string; contentIndex?: number; statusCode?: string }
  | { kind: "audio_stop"; responseId: string; turnId?: string; reason?: string }
  | { kind: "text_delta"; responseId: string; turnId?: string; delta: string; snapshot?: boolean }
  | { kind: "text_done"; responseId: string; turnId?: string; text: string }
  | {
      kind: "tool_calls";
      responseId: string;
      turnId?: string;
      calls: Array<{ callId: string; name: string; argumentsJson: string }>;
      batch?: "open" | "close";
    }
  | { kind: "tool_output_confirmed"; callId: string; itemId?: string; followUpMessages: Record<string, unknown>[] }
  | { kind: "response_cancelled"; responseId: string; turnId?: string; text?: string; reason?: string }
  | { kind: "response_done"; responseId: string; turnId?: string; usage?: Record<string, number> }
  | {
      kind: "error";
      message: string;
      code?: string;
      clientEventId?: string;
      responseId?: string;
    }
  | { kind: "ignored"; responseId?: string };

export type RealtimeProactiveSpeech = {
  spokenText: string;
  instructions?: string;
  readonly verbatim?: boolean;
};

export interface RealtimeProtocolAdapter {
  readonly providerId: RealtimeProviderId;
  readonly model: string;
  readonly inputSampleRate: 16000 | 24000;
  readonly outputSampleRate: 24000;
  readonly turnSemantics: RealtimeTurnSemantics;
  connectTarget(apiKey: string): { url: string; headers: Record<string, string> };
  createHandshakeMessages(tools: VoiceToolSchema[], options?: { voiceId?: string; instructions?: string; purpose?: "conversation" | "preview" }): Record<string, unknown>[];
  encodeInstructionsUpdate(instructions: string): Record<string, unknown>;
  encodeProactiveSpeech(speech: RealtimeProactiveSpeech): Record<string, unknown>[];
  encodePreviewSpeech?(sampleText: string): Record<string, unknown>[];
  encodeAudioAppend(pcm16k: Uint8Array): Record<string, unknown> | Uint8Array;
  encodeMute(muted: boolean): Record<string, unknown> | null;
  encodeToolReply(callId: string, output: unknown): Record<string, unknown>[];
  encodeToolContinuation(callIds: string[]): Record<string, unknown>[];
  encodeInterrupt(context: RealtimeInterruptContext): Record<string, unknown>[];
  encodePlaybackChunkCompleted?(chunk: { responseId: string; turnId: string; chunkId: string }): Record<string, unknown> | null;
  encodePlaybackCompleted?(turn: { responseId: string; turnId: string }): Record<string, unknown> | null;
  encodePlaybackStopped?(turn: { responseId: string; turnId: string; playedMs: number; reason?: string }): Record<string, unknown> | null;
  encodeSessionClose(): Record<string, unknown> | null;
  renderPreviewInstructions(sampleText: string): string | null;
  parseServerEvent(event: Record<string, unknown> | Uint8Array): NormalizedRealtimeEvent;
}

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? value as Record<string, unknown> : {};
const string = (value: unknown): string => typeof value === "string" ? value : "";
const reply = (output: unknown): string => typeof output === "string" ? output : JSON.stringify(output);
const responseId = (event: Record<string, unknown>): string =>
  string(event.response_id) || string(object(event.response).id);
const audioIdentity = (event: Record<string, unknown>) => ({
  ...(string(event.item_id) ? { itemId: string(event.item_id) } : {}),
  ...(typeof event.content_index === "number" ? { contentIndex: event.content_index } : {}),
});

/** Every emitted frame is independent; no adapter state is shared between sessions. */
export function createDoubaoDuplexV3Protocol(options: { instructions?: string; model?: string; baseUrl?: string } = {}): RealtimeProtocolAdapter {
  const model = options.model || "1.2.6.1";
  return {
    providerId: "doubao", model, inputSampleRate: 16000, outputSampleRate: 24000,
    turnSemantics: {
      // 豆包由服务端裁定取消，语音更新是累计假设；本地只排空已收到的音频。
      userSpeechInterruptsPlayback: true,
      interrupt: {
        afterResponseDone: "drain-locally",
        cancel: "any-trigger",
        discard: "always",
        cancelEventId: false,
        settle: "provider-event",
        playbackReceipts: false,
      },
      proactiveSpeechTranscript: "on-commit",
      readyMicState: "when-muted",
      audioStartedEstablishesResponse: false,
      tools: { continuation: "provider", batches: "single" },
      previewInput: "generated",
      previewCompletion: "playback-drained",
    },
    connectTarget: (apiKey) => ({
      url: options.baseUrl || DEFAULT_VOICE_ENDPOINTS.doubao,
      headers: { "X-Api-Key": apiKey },
    }),
    createHandshakeMessages: (tools, sessionOptions) => [{
      type: "session.create",
      session: {
        model, instructions: sessionOptions?.instructions ?? options.instructions ?? "", tools,
        audio: {
          input: { format: { type: "pcm", rate: 16000 } },
          output: { format: { type: "pcm_s16le", rate: 24000 }, voice: sessionOptions?.voiceId || "zh_female_vv_jupiter_bigtts" },
        },
      },
      extension: {
        tts: { extra: { max_length_to_filter_parenthesis: 100 } },
        asr: { extra: { end_smooth_window_ms: 2500, enable_custom_vad: true } },
      },
    }],
    encodeInstructionsUpdate: (instructions) => ({ type: "session.update", session: { instructions } }),
    encodeProactiveSpeech: ({ spokenText, instructions }) => {
      const frames: Record<string, unknown>[] = [];
      if (instructions !== undefined) {
        frames.push({ type: "session.update", session: { instructions } });
      }
      const clean = spokenText.trim();
      if (clean) {
        frames.push({ type: "speech_text_buffer.commit", text: clean });
      }
      return frames;
    },
    encodePreviewSpeech: (sampleText) => {
      const clean = sampleText.trim();
      return clean ? [{ type: "speech_text_buffer.commit", text: clean }] : [];
    },
    encodeAudioAppend: (pcm) => ({ type: "input_audio_buffer.append", audio: Buffer.from(pcm).toString("base64") }),
    encodeMute: (muted) => ({ type: muted ? "input_audio_mute.commit" : "input_audio_unmute.commit" }),
    encodeToolReply: (callId, output) => [{ type: "conversation.item.create", items: [{ call_id: callId, role: "tool", content: [{ type: "input_text", text: reply(output) }] }] }],
    encodeToolContinuation: () => [],
    encodeInterrupt: () => [{ type: "response.cancel" }],
    encodeSessionClose: () => ({ type: "session.close" }),
    renderPreviewInstructions: () => null,
    parseServerEvent(event) {
      if (event instanceof Uint8Array) return { kind: "ignored" };
      const type = string(event.type), id = responseId(event);
      switch (type) {
        case "session.created": return { kind: "session_ready", sessionId: string(object(event.session).id) || undefined };
        case "response.created": return { kind: "response_started", responseId: id };
        case "response.output_audio.started": return { kind: "audio_started", responseId: id };
        case "response.output_audio.delta": return { kind: "audio_delta", responseId: id, pcmBase64: string(event.delta) };
        case "response.output_audio.done": return { kind: "audio_done", responseId: id, statusCode: String(event.status_code ?? "") };
        case "response.output_text.delta": return { kind: "text_delta", responseId: id, delta: string(event.delta) };
        case "response.output_text.done": return { kind: "text_done", responseId: id, text: string(event.text) };
        case "input_audio_buffer.speech_started": return { kind: "user_speech_started" };
        case "conversation.item.input_audio_transcription.started": return { kind: "user_transcription_started" };
        // Doubao's delta contains the full current hypothesis, not an append-only fragment.
        case "conversation.item.input_audio_transcription.delta": return { kind: "user_transcription_update", text: string(event.delta), itemId: string(event.item_id) || undefined };
        case "input_audio_buffer.committed":
        case "input_audio_buffer.speech_stopped": return { kind: "user_speech_stopped", itemId: string(event.item_id) || undefined };
        case "conversation.item.input_audio_transcription.completed": return { kind: "user_speech_stopped", transcript: string(event.text) || undefined, itemId: string(event.item_id) || undefined, transcriptionFinal: true };
        case "conversation.item.input_audio_transcription.failed": return { kind: "user_transcription_failed", itemId: string(event.item_id) || undefined };
        case "response.function_call_arguments.done": {
          const items = Array.isArray(event.items) ? event.items.slice(0, 8) : [event];
          return { kind: "tool_calls", responseId: id, calls: items.map((item) => object(item)).map((item) => ({ callId: string(item.call_id), name: string(item.name), argumentsJson: string(item.arguments) })) };
        }
        case "response.canceled":
        case "response.cancelled": return { kind: "response_cancelled", responseId: id };
        case "response.done": return object(event.response).status === "cancelled" ? { kind: "response_cancelled", responseId: id } : { kind: "response_done", responseId: id };
        case "error":
        case "session.error": return { kind: "error", message: string(object(event.error).message) || "Provider error", code: string(object(event.error).code) || undefined, clientEventId: string(object(event.error).event_id) || undefined, responseId: id || undefined };
        default: return type.startsWith("response.")
          ? { kind: "ignored", responseId: id || undefined }
          : { kind: "ignored" };
      }
    },
  };
}

/** Linear interpolation preserves 20 ms frame duration (320 samples -> 480). */
export function resamplePcm16To24k(pcm: Uint8Array): Uint8Array {
  const count = Math.floor(pcm.byteLength / 2), targetCount = Math.floor(count * 3 / 2);
  const source = new DataView(pcm.buffer, pcm.byteOffset, count * 2);
  const result = new Uint8Array(targetCount * 2), output = new DataView(result.buffer);
  for (let i = 0; i < targetCount; i++) {
    const position = i * 2 / 3, left = Math.floor(position), right = Math.min(count - 1, left + 1);
    const sample = source.getInt16(left * 2, true) * (1 - (position - left)) + source.getInt16(right * 2, true) * (position - left);
    output.setInt16(i * 2, Math.round(sample), true);
  }
  return result;
}

/** 2:1 box-filter decimation converts 48 kHz mono PCM16LE to 24 kHz mono PCM16LE. */
export function downsamplePcm48To24k(pcm: Uint8Array): Uint8Array {
  const count = Math.floor(pcm.byteLength / 2);
  const targetCount = Math.floor(count / 2);
  const source = new DataView(pcm.buffer, pcm.byteOffset, count * 2);
  const result = new Uint8Array(targetCount * 2);
  const output = new DataView(result.buffer);
  for (let i = 0; i < targetCount; i++) {
    const left = source.getInt16(i * 4, true);
    const right = source.getInt16(i * 4 + 2, true);
    output.setInt16(i * 2, Math.round((left + right) / 2), true);
  }
  return result;
}

const truncateUnicode = (text: string, maxChars: number): string => {
  const chars = Array.from(text);
  return chars.length <= maxChars ? text : chars.slice(0, maxChars).join("");
};

export function createOpenAiRealtimeProtocol(options: { instructions?: string; model?: string; baseUrl?: string; providerId?: RealtimeProviderId } = {}): RealtimeProtocolAdapter {
  const model = options.model || "gpt-realtime";
  return {
    providerId: options.providerId || "openai", model, inputSampleRate: 24000, outputSampleRate: 24000,
    turnSemantics: {
      // OpenAI 需要本地截断已播放音频，只有手动打断才发送 response.cancel；取消后丢弃仍到达的音频。
      userSpeechInterruptsPlayback: true,
      interrupt: {
        afterResponseDone: "send-to-provider",
        cancel: "manual-while-generating",
        discard: "when-cancel-sent",
        cancelEventId: true,
        settle: "provider-event",
        playbackReceipts: false,
      },
      proactiveSpeechTranscript: "provider",
      readyMicState: "when-muted",
      audioStartedEstablishesResponse: false,
      tools: { continuation: "after-output", batches: "single" },
      previewInput: "generated",
      previewCompletion: "playback-drained",
    },
    connectTarget: (apiKey) => ({
      url: `${options.baseUrl || DEFAULT_VOICE_ENDPOINTS.openai}${(options.baseUrl || "").includes("?") ? "&" : "?"}model=${encodeURIComponent(model)}`,
      headers: { Authorization: `Bearer ${apiKey}` },
    }),
    createHandshakeMessages: (tools, sessionOptions) => [{
      type: "session.update", session: {
        type: "realtime", output_modalities: ["audio"], instructions: sessionOptions?.instructions ?? options.instructions ?? "",
        tools, audio: {
          input: { format: { type: "audio/pcm", rate: 24000 }, transcription: { model: "gpt-4o-mini-transcribe" }, turn_detection: sessionOptions?.purpose === "preview" ? null : { type: "server_vad" } },
          output: { format: { type: "audio/pcm", rate: 24000 }, voice: sessionOptions?.voiceId || "marin" },
        },
      },
    }],
    encodeInstructionsUpdate: (instructions) => ({ type: "session.update", session: { type: "realtime", instructions } }),
    encodeProactiveSpeech: ({ spokenText, instructions, verbatim }) => {
      const frames: Record<string, unknown>[] = [];
      if (instructions !== undefined) {
        frames.push({ type: "session.update", session: { type: "realtime", instructions } });
      }
      const clean = spokenText.trim();
      if (clean) {
        const promptText = verbatim
          ? `[Verbatim Announcement] Read this announcement aloud word-for-word without paraphrasing, summarizing, or adding questions: ${clean}`
          : `[Background Task Update] Deliver this update naturally and concisely to the user in the current conversation language: ${clean}`;
        frames.push(
          {
            type: "conversation.item.create",
            item: {
              type: "message",
              role: "user",
              content: [
                {
                  type: "input_text",
                  text: promptText,
                },
              ],
            },
          },
          { type: "response.create" },
        );
      }
      return frames;
    },
    encodePreviewSpeech: (sampleText) => {
      const clean = sampleText.trim();
      if (!clean) return [];
      return [
        {
          type: "conversation.item.create",
          item: {
            type: "message",
            role: "user",
            content: [
              {
                type: "input_text",
                text: `Please read the following sample line verbatim without extra commentary: ${clean}`,
              },
            ],
          },
        },
        { type: "response.create" },
      ];
    },
    // App 音频管线固定 16 kHz，OpenAI 输入要求 24 kHz，发送前插值重采样。
    encodeAudioAppend: (pcm) => ({ type: "input_audio_buffer.append", audio: Buffer.from(resamplePcm16To24k(pcm)).toString("base64") }),
    encodeMute: (muted) => muted ? { type: "input_audio_buffer.clear" } : null,
    encodeToolReply: (callId, output) => [
      { type: "conversation.item.create", item: { type: "function_call_output", call_id: callId, output: reply(output) } },
    ],
    // OpenAI 不会自动续答；工具输出进入会话后必须显式再请求一次 response。
    encodeToolContinuation: () => [{ type: "response.create" }],
    encodeInterrupt(context) {
      const frames: Record<string, unknown>[] = [];
      // 先截断本地播放位置，再按需取消生成，保证服务端账本与用户实际听到的内容一致。
      if (context.playback) frames.push({ type: "conversation.item.truncate", item_id: context.playback.itemId, content_index: context.playback.contentIndex, audio_end_ms: Math.max(0, Math.floor(context.playback.playedMs)) });
      if (context.trigger === "manual" && context.responseInProgress) frames.push({ type: "response.cancel", ...(context.cancelEventId ? { event_id: context.cancelEventId } : {}) });
      return frames;
    },
    encodeSessionClose: () => null,
    renderPreviewInstructions: () => null,
    parseServerEvent(event) {
      if (event instanceof Uint8Array) return { kind: "ignored" };
      const type = string(event.type), id = responseId(event), identity = audioIdentity(event);
      switch (type) {
        case "session.updated": return { kind: "session_ready", sessionId: string(object(event.session).id) || undefined };
        case "response.created": return { kind: "response_started", responseId: id };
        case "response.content_part.added": return object(event.part).type === "audio" ? { kind: "audio_started", responseId: id, ...identity } : { kind: "ignored", responseId: id || undefined };
        case "response.output_audio.delta":
        case "response.audio.delta": return { kind: "audio_delta", responseId: id, pcmBase64: string(event.delta), ...identity };
        case "response.output_audio.done":
        case "response.audio.done": return { kind: "audio_done", responseId: id, ...identity };
        case "response.output_audio_transcript.delta":
        case "response.audio_transcript.delta":
        case "response.output_text.delta": return { kind: "text_delta", responseId: id, delta: string(event.delta) };
        case "response.output_audio_transcript.done":
        case "response.audio_transcript.done":
        case "response.output_text.done": return { kind: "text_done", responseId: id, text: string(event.transcript) || string(event.text) };
        case "input_audio_buffer.speech_started": return { kind: "user_speech_started" };
        case "input_audio_buffer.speech_stopped":
        case "input_audio_buffer.committed": return { kind: "user_speech_stopped", itemId: string(event.item_id) || undefined };
        case "conversation.item.input_audio_transcription.completed": return { kind: "user_speech_stopped", transcript: string(event.transcript) || undefined, itemId: string(event.item_id) || undefined, transcriptionFinal: true };
        case "conversation.item.input_audio_transcription.failed": return { kind: "user_transcription_failed", message: string(object(event.error).message), itemId: string(event.item_id) || undefined };
        case "response.function_call_arguments.done": return { kind: "tool_calls", responseId: id, calls: [{ callId: string(event.call_id), name: string(event.name), argumentsJson: string(event.arguments) }] };
        case "response.done": {
          const response = object(event.response);
          if (response.status === "cancelled") return { kind: "response_cancelled", responseId: id };
          if (response.status === "failed") {
            const detailError = object(object(response.status_details).error);
            return {
              kind: "error",
              message: string(detailError.message) || "Response generation failed",
              code: string(detailError.code),
              clientEventId: "",
              responseId: id,
            };
          }
          const usage = object(response.usage);
          return { kind: "response_done", responseId: id, usage: Object.fromEntries(Object.entries(usage).filter(([, value]) => typeof value === "number")) as Record<string, number> };
        }
        case "error": return { kind: "error", message: string(object(event.error).message) || "Provider error", code: string(object(event.error).code), clientEventId: string(object(event.error).event_id), responseId: id || undefined };
        default: return type.startsWith("response.")
          ? { kind: "ignored", responseId: id || undefined }
          : { kind: "ignored" };
      }
    },
  };
}

export function createMossLiveProtocol(options: { instructions?: string; model?: string; baseUrl?: string; personaPrompt?: string } = {}): RealtimeProtocolAdapter {
  const model = options.model || "moss-live-1.0";
  const defaultPersonaPrompt =
    options.personaPrompt ||
    "You are LULU, a playful, warm, and capable desktop robot companion.";
  let pendingHandshake: {
    tools: VoiceToolSchema[];
    voiceId?: string;
    instructions: string;
    purpose: "conversation" | "preview";
  } = {
    tools: [],
    instructions: options.instructions ?? "",
    purpose: "conversation",
  };
  let currentSessionId: string | undefined;
  let currentRunId = "";
  let currentTurnId = "";
  let lastTurnId = "";
  let downstreamSampleRate: 16000 | 24000 | 48000 = 24000;
  let pendingAudioContext:
    | {
        responseId: string;
        turnId: string;
        chunkId: string;
        durationMs?: number;
      }
    | undefined;

  return {
    providerId: "moss",
    model,
    inputSampleRate: 16000,
    outputSampleRate: 24000,
    turnSemantics: {
      // MOSS 由 server VAD 和播放回执驱动；本地打断只停止播放并把已播边界回传。
      userSpeechInterruptsPlayback: false,
      interrupt: {
        afterResponseDone: "send-to-provider",
        cancel: "never",
        discard: "while-awaiting-run",
        cancelEventId: false,
        settle: "audio-boundary",
        playbackReceipts: true,
      },
      proactiveSpeechTranscript: "provider",
      readyMicState: "always",
      audioStartedEstablishesResponse: true,
      tools: { continuation: "after-acknowledgement", batches: "acknowledged" },
      previewInput: "prerecorded",
      previewCompletion: "provider-terminal",
    },
    connectTarget: (apiKey) => ({
      url: `${options.baseUrl || DEFAULT_VOICE_ENDPOINTS.moss}${(options.baseUrl || "").includes("?") ? "&" : "?"}model=${encodeURIComponent(model)}`,
      headers: { Authorization: `Bearer ${apiKey.trim()}` },
    }),
    createHandshakeMessages(tools, sessionOptions) {
      // MOSS 的 session 配置依赖 attach 后回传的 session_id，因此握手内容先缓存到 session_attached。
      pendingHandshake = {
        tools: sessionOptions?.purpose === "preview" ? [] : tools,
        voiceId: sessionOptions?.voiceId?.trim() || undefined,
        instructions: sessionOptions?.instructions ?? options.instructions ?? "",
        purpose: sessionOptions?.purpose ?? "conversation",
      };
      currentSessionId = undefined;
      currentRunId = "";
      currentTurnId = "";
      lastTurnId = "";
      downstreamSampleRate = 24000;
      pendingAudioContext = undefined;
      return [{ action: "attach_session", session_id: null }];
    },
    encodeInstructionsUpdate: (instructions) => ({
      action: "session.update",
      session: {
        instructions: truncateUnicode(instructions, 16000),
      },
    }),
    encodeProactiveSpeech: ({ spokenText, instructions }) => {
      const frames: Record<string, unknown>[] = [];
      if (instructions !== undefined) {
        frames.push({
          action: "session.update",
          session: {
            instructions: truncateUnicode(instructions, 16000),
          },
        });
      }
      const clean = spokenText.trim();
      if (clean) {
        frames.push({
          action: "session.commentary.append",
          content: truncateUnicode(clean, 2000),
          status: "completed",
        });
      }
      return frames;
    },
    // Preview is a real voice turn driven by the App's prerecorded greeting.
    // 试听同样走真实麦克风 turn，先启用 mic，再由 App 播放预录问候。
    encodePreviewSpeech: () => [{ action: "mic_state", enabled: true }],
    encodeAudioAppend: (pcm16k) => pcm16k,
    encodeMute: (muted) => ({ action: "mic_state", enabled: !muted }),
    encodeToolReply: (callId, output) => [
      {
        action: "conversation.item.create",
        item: {
          type: "function_call_output",
          call_id: callId,
          output: reply(output),
        },
      },
    ],
    encodeToolContinuation: (callIds) => [
      {
        action: "response.create",
        response: {
          call_ids: callIds,
        },
      },
    ],
    encodeInterrupt: () => [],
    encodePlaybackChunkCompleted: ({ responseId, turnId, chunkId }) =>
      responseId && turnId && chunkId
        ? {
            action: "playback.chunk.completed",
            run_id: responseId,
            turn_id: turnId,
            chunk_id: chunkId,
          }
        : null,
    encodePlaybackCompleted: ({ responseId, turnId }) =>
      responseId && turnId
        ? {
            action: "playback.completed",
            run_id: responseId,
            turn_id: turnId,
          }
        : null,
    encodePlaybackStopped: ({ responseId, turnId, playedMs, reason }) =>
      responseId && turnId
        ? {
            action: "playback.stopped",
            run_id: responseId,
            turn_id: turnId,
            played_audio_ms: Math.max(0, Math.round(playedMs)),
            ...(reason ? { reason } : {}),
          }
        : null,
    encodeSessionClose: () => null,
    renderPreviewInstructions: (sampleText) =>
      `这是音色试听。听到问候后，只朗读下面引号内的完整文本，不增加解释或其他内容：\n${JSON.stringify(sampleText)}`,
    parseServerEvent(event) {
      if (event instanceof Uint8Array) {
        // 二进制音频不带 ID，必须借用最近一次 response.audio.context 才能归档到正确 turn。
        const ctx = pendingAudioContext;
        const pcm24k =
          // 协商采样率为 48 kHz 且未收到服务端 duration_ms 时降采样到 24 kHz；已附带 duration_ms 时直接透传。
          downstreamSampleRate === 48000 && ctx?.durationMs === undefined
            ? downsamplePcm48To24k(event)
            : downstreamSampleRate === 16000
              ? resamplePcm16To24k(event)
              : event;
        const resolvedResponseId = ctx?.responseId || currentRunId;
        const resolvedTurnId = ctx?.turnId || currentTurnId || undefined;
        const resolvedChunkId = ctx?.chunkId || undefined;
        return {
          kind: "audio_delta",
          responseId: resolvedResponseId,
          turnId: resolvedTurnId,
          chunkId: resolvedChunkId,
          itemId: resolvedChunkId,
          durationMs: ctx?.durationMs ?? Math.round(pcm24k.byteLength / 48),
          pcmBase64: Buffer.from(pcm24k).toString("base64"),
          pcmBytes: pcm24k,
        };
      }

      const action = string(event.action) || string(event.type);
      const data = event.data && typeof event.data === "object" ? object(event.data) : event;
      const runId = string(data.run_id) || string(data.response_id) || string(object(data.response).id);
      const turnId = string(data.turn_id) || string(data.source_turn) || string(data.turn);
      // MOSS 会在不同事件里省略 run/turn 字段，解析时用 current/last 回填以保持同一轮关联。
      if (runId) currentRunId = runId;
      if (turnId) {
        currentTurnId = turnId;
        lastTurnId = turnId;
      }

      switch (action) {
        case "session_attached": {
          currentSessionId = string(data.session_id) || undefined;
          const followUpMessages: Record<string, unknown>[] = [
            {
              action: "media.configure",
              output_audio: {
                format: "pcm16",
                sample_rate: 24000,
              },
            },
          ];
          if (pendingHandshake.voiceId) {
            followUpMessages.push({
              action: "change_voice",
              voice_name: pendingHandshake.voiceId,
            });
          }
          followUpMessages.push({
            action: "session.update",
            session: {
              persona: {
                name: "LULU",
                prompt: truncateUnicode(defaultPersonaPrompt, 8000),
              },
              instructions: truncateUnicode(pendingHandshake.instructions, 16000),
              tools: pendingHandshake.tools,
            },
          });
          return {
            kind: "session_attached",
            sessionId: currentSessionId,
            followUpMessages,
          };
        }
        case "media.configured": {
          const err = string(data.error);
          if (err) {
            return {
              kind: "error",
              code: "media_configure_failed",
              message: `media.configured: ${err}`,
            };
          }
          const rate = Number(object(data.output_audio).sample_rate);
          if (rate === 16000 || rate === 24000 || rate === 48000) {
            downstreamSampleRate = rate;
          }
          return { kind: "ignored" };
        }
        case "voice_changed":
          return { kind: "ignored" };
        case "session.updated": {
          const err = string(data.error);
          if (err) {
            return {
              kind: "error",
              code: "session_update_failed",
              message: `session.updated: ${err}`,
            };
          }
          return {
            kind: "session_ready",
            sessionId: currentSessionId,
          };
        }
        case "client_context.updated": {
          const err = string(data.error);
          if (data.accepted === false || err) {
            return {
              kind: "error",
              code: "client_context_failed",
              message: `client_context.updated: ${err || "rejected"}`,
            };
          }
          return { kind: "ignored" };
        }
        case "input.speech.started":
          return { kind: "user_speech_started" };
        case "input.speech.stopped":
          return { kind: "user_speech_stopped", itemId: turnId || undefined };
        case "input.transcript.updated":
        case "input.transcript.revised":
          return {
            kind: "user_transcription_update",
            text: string(data.text),
            itemId: turnId || undefined,
          };
        case "input.transcript.done":
          return {
            kind: "user_speech_stopped",
            transcript: string(data.text) || undefined,
            itemId: turnId || undefined,
            transcriptionFinal: true,
          };
        case "output.transcript.updated":
          return {
            kind: "text_delta",
            responseId: runId || currentRunId,
            turnId: turnId || currentTurnId || undefined,
            delta: string(data.text),
            snapshot: true,
          };
        case "output.transcript.done":
          return {
            kind: "text_done",
            responseId: runId || currentRunId,
            turnId: turnId || currentTurnId || undefined,
            text: string(data.text),
          };
        case "response.audio.started":
          return {
            kind: "audio_started",
            responseId: runId || currentRunId,
            turnId: turnId || currentTurnId || undefined,
          };
        case "response.audio.context":
          pendingAudioContext = {
            responseId: runId || currentRunId,
            turnId: turnId || currentTurnId,
            chunkId: string(data.chunk_id),
            ...(typeof data.duration_ms === "number" ? { durationMs: data.duration_ms } : {}),
          };
          return { kind: "ignored", responseId: runId || currentRunId || undefined };
        case "response.audio.done": {
          const done = {
            kind: "audio_done" as const,
            responseId: runId || currentRunId,
            turnId: turnId || currentTurnId || undefined,
          };
          pendingAudioContext = undefined;
          currentRunId = "";
          currentTurnId = "";
          return done;
        }
        case "response.audio.stop":
          pendingAudioContext = undefined;
          return {
            kind: "audio_stop",
            responseId: runId || currentRunId,
            turnId: turnId || currentTurnId || undefined,
            reason: string(data.reason) || undefined,
          };
        case "response.interrupted":
          pendingAudioContext = undefined;
          return {
            kind: "response_cancelled",
            responseId: runId || currentRunId,
            turnId: turnId || currentTurnId || undefined,
            text: string(data.text) || undefined,
            reason: string(data.reason) || undefined,
          };
        case "response.ended": {
          pendingAudioContext = undefined;
          const status = string(data.status);
          if (status === "failed") {
            return {
              kind: "error",
              code: "response_failed",
              message: `MOSS-Live response failed (run_id=${runId || currentRunId || "unknown"})`,
              responseId: runId || currentRunId || undefined,
            };
          }
          if (status === "aborted") {
            return {
              kind: "response_cancelled",
              responseId: runId || currentRunId,
              turnId: turnId || currentTurnId || undefined,
              reason: "aborted",
            };
          }
          return {
            kind: "response_done",
            responseId: runId || currentRunId,
            turnId: turnId || currentTurnId || undefined,
          };
        }
        case "response.function_call_arguments.done":
          return {
            kind: "tool_calls",
            responseId: runId || currentRunId,
            turnId: turnId || lastTurnId || currentTurnId || undefined,
            batch: "open",
            calls: [
              {
                callId: string(data.call_id) || string(data.item_id),
                name: string(data.name),
                argumentsJson: string(data.arguments),
              },
            ],
          };
        case "response.done": {
          const response = object(data.response);
          const outputs = Array.isArray(response.output) ? response.output : [];
          const calls = outputs
            .map((item) => object(item))
            .filter((item) => string(item.type) === "function_call" && string(item.call_id) && string(item.name))
            .map((item) => ({
              callId: string(item.call_id),
              name: string(item.name),
              argumentsJson: string(item.arguments),
            }));
          if (calls.length > 0) {
            // response.done 也承担工具批次收尾；有 function_call 时发 close，避免被当成普通完成。
            return {
              kind: "tool_calls",
              responseId: string(response.id) || runId || currentRunId,
              turnId: turnId || lastTurnId || currentTurnId || undefined,
              batch: "close",
              calls,
            };
          }
          return {
            kind: "ignored",
            responseId: string(response.id) || runId || currentRunId || undefined,
          };
        }
        case "conversation.item.created": {
          const item = object(data.item);
          const callId = string(item.call_id);
          if (string(item.type) === "function_call_output" && callId) {
            return {
              kind: "tool_output_confirmed",
              callId,
              itemId: string(item.id) || undefined,
              followUpMessages: [
                {
                  action: "response.create",
                  response: {
                    call_ids: [callId],
                  },
                },
              ],
            };
          }
          return { kind: "ignored" };
        }
        case "error":
        case "voice.error": {
          const errObj = data.error && typeof data.error === "object" ? object(data.error) : data;
          const code = string(errObj.code) || (action === "voice.error" ? "voice_error" : "moss_error");
          const message = string(errObj.message) || string(data.message) || "MOSS-Live error";
          return {
            kind: "error",
            code,
            message,
            clientEventId: string(errObj.client_event_id),
            ...(runId ? { responseId: runId } : {}),
          };
        }
        default:
          return action.startsWith("response.")
            ? { kind: "ignored", responseId: runId || currentRunId || undefined }
            : { kind: "ignored" };
      }
    },
  };
}

export function resolveRealtimeProtocol(config: { providerId?: RealtimeProviderId; instructions?: string; model?: string; baseUrl?: string } = {}): RealtimeProtocolAdapter {
  // 未显式指定 provider 时沿用豆包；其他自定义 provider 走 OpenAI 兼容协议。
  if (config.providerId === "moss" || config.providerId === "moss-live") {
    return createMossLiveProtocol(config);
  }
  return config.providerId && config.providerId !== "doubao"
    ? createOpenAiRealtimeProtocol({ ...config, providerId: config.providerId })
    : createDoubaoDuplexV3Protocol(config);
}
