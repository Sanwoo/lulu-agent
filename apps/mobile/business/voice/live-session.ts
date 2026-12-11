import { randomUUID } from "node:crypto";
import {
  replyTextLanguage,
  type ConversationLanguage,
} from "@lulu/runtime/agent/language";
import {
  NOOP_TRACER,
  type LangfuseTracer,
  type TraceContext,
  type VoiceConversationMessage,
} from "@lulu/runtime/telemetry";
import { VoiceAudioPipeline } from "./audio-pipeline.js";
import { NoticeQueue } from "./notice-queue.js";
import type {
  RealtimeProtocolAdapter,
  NormalizedRealtimeEvent,
} from "./protocol.js";
import { createVoiceTools } from "./tools/index.js";
import type { VoiceToolHost } from "./tools/types.js";
import {
  RealtimeAgent,
  RealtimeSession,
  type RealtimeItem,
} from "@openai/agents-realtime";
import { NativeRealtimeTransport } from "./sdk-transport.js";
import { describeVoiceFailure, nativeAudioFailure } from "./failure.js";
import type {
  AiTurnDraft,
  PluginVoiceTool,
  ToolCallBailResult,
  UserTurnBailResult,
} from "../plugins/core/contracts.js";
import type {
  VoiceAudioPort,
  VoiceProactiveNotice,
  VoiceSocket,
  VoiceState,
  VoiceTaskBridge,
} from "./types.js";
import {
  VoiceTurnController,
  type VoiceTurnContext,
  type VoiceTurnEffect,
  type VoiceTurnInput,
} from "./turn-controller.js";
import { formatMessage } from "../../shared/i18n/messages.js";
import { conversationHistory, previewSample, renderLiveInstructions } from "./session-instructions.js";

const CONNECT_DEADLINE_MS = 15_000;
const CANCEL_ACK_DEADLINE_MS = 4_000;
const IDLE_SLEEP_MS = 12_000;
const TICK_INTERVAL_MS = 20;
const MAX_NOTICE_QUEUE = 8;
const MAX_SEEN_NOTICE_IDS = 128;

export interface LiveVoiceSessionOptions {
  apiKey: string;
  voiceId: string;
  purpose?: "conversation" | "preview";
  previewText?: string;
  initialLanguage: ConversationLanguage;
  initialContextNote?: string;
  initialPluginContext?: string;
  pluginVoiceTools?: readonly PluginVoiceTool[];
  evaluateVoiceToolCall?: (call: {
    toolName: string;
    arguments: Record<string, unknown>;
  }) => Promise<(Exclude<ToolCallBailResult, undefined> & { readonly pluginId?: string }) | undefined>;
  evaluateVoiceUserTurn?: (
    text: string,
  ) => Promise<(Exclude<UserTurnBailResult, undefined> & { readonly pluginId?: string }) | undefined>;
  assembleVoiceTurn?: (text: string) => Promise<AiTurnDraft>;
  sessionId?: string;
  history?: VoiceConversationMessage[];
  onConversation?: (messages: VoiceConversationMessage[]) => void;
  fromWakeWord: boolean;
  readonly initialMuted?: boolean;
  protocol: RealtimeProtocolAdapter;
  audio: VoiceAudioPort;
  previewInput?: () => Promise<Uint8Array>;
  connect: (
    url: string,
    options: { headers: Record<string, string>; signal?: AbortSignal },
  ) => Promise<VoiceSocket>;
  tracer?: LangfuseTracer;
  requestTask?: (
    prompt: string,
    traceContext?: TraceContext,
  ) => Promise<string>;
  taskBridge?: VoiceTaskBridge;
  home?: VoiceToolHost["home"];
  expression?: VoiceToolHost["expression"];
  schedule?: VoiceToolHost["schedule"];
  /** Fired when the provider reports a new user utterance; clears autonomous expressions. */
  onUserSpeechStarted?: () => void;
  isQuietHoursNow?: () => boolean;
  onConversationActivity?: () => void;
  redactSecrets?: (text: string) => string;
  onStatePatch: (
    patch: Partial<
      Pick<
        VoiceState,
        | "phase"
        | "muted"
        | "transcript"
        | "userTranscript"
        | "purpose"
        | "activeVoiceId"
        | "error"
      >
    >,
  ) => void;
  onAudioLevel?: (level: number) => void;
  onSessionComplete: () => void;
  onSessionError: (errorMessage: string, failure?: ReturnType<typeof describeVoiceFailure>) => void;
}

/**
 * Owns the lifecycle and I/O of one foreground Realtime WebSocket session:
 * audio, UI state, timers and `WHEN_IDLE` proactive announcements. Turn
 * transitions and preview completion are delegated to `VoiceTurnController`.
 */
export class LiveVoiceSession {
  private readonly audioPipeline = new VoiceAudioPipeline();
  private previewPcm?: Uint8Array;
  private previewOffset = 0;
  private readonly transport: NativeRealtimeTransport;
  private readonly agent: RealtimeAgent;
  private readonly session: RealtimeSession;
  // 工具执行期间不能进入 idle，也不能穿插主动播报。
  private toolsRunning = 0;
  // 当前会话的可播队列；同一通知可能跨 socket 重建再次到达，只保留最近 128 个 id 去重。
  private readonly notices = new NoticeQueue(
    MAX_NOTICE_QUEUE,
    MAX_SEEN_NOTICE_IDS,
    (notice, reason) =>
      this.resolveSpokenNotice(notice, {
        completed: false,
        interruptedReason: reason,
      }),
  );
  private conversationLanguage: ConversationLanguage;
  private continuingLanguage = false;
  private contextNote: string;
  private pluginContextNote: string;
  private turnWaterfallNote = "";
  private activeSpokenNotice?: VoiceProactiveNotice;
  private noticeResponseRequested = false;
  private readonly resolvedNoticeCallbacks = new WeakSet<VoiceProactiveNotice>();
  private phase: "connecting" | "listening" | "speaking" = "connecting";
  private muted = false;
  private transcript = "";
  private transcriptTurnOpen = false;
  private transcriptResponseId = "";
  private userTranscript = "";
  private readonly purpose: "conversation" | "preview";
  private readonly turns: VoiceTurnController;
  private silenceSince = 0;
  private idleHoldUntilMs = 0;
  private currentUtteranceTranscript = "";
  private utteranceSeq = 0;
  private evaluatedUtteranceSeq = -1;
  private lastEvaluatedItemId = "";
  private pendingInstructionSync = false;
  private pendingInstructionSyncStage = "context.update";

  private get socket(): VoiceSocket | undefined {
    return this.transport.socket;
  }
  private get writeQueue(): Promise<void> {
    return this.transport.pendingWrites;
  }
  private tickTimer?: ReturnType<typeof setTimeout>;
  /** 本拍开始时刻，用于把本拍执行耗时从下一次等待里扣掉。 */
  private tickStartedAt = 0;
  /** 上一拍 timer 实际触发晚于计划时刻的毫秒数，下一拍从等待里扣回。 */
  private tickDebtMs = 0;
  private deadlineTimer?: ReturnType<typeof setTimeout>;
  private idleTimer?: ReturnType<typeof setTimeout>;
  private awaitingTimer?: ReturnType<typeof setTimeout>;

  private audioWriting = false;
  private dispatchingNotice = false;

  private disposed = false;
  private readonly sessionId: string;
  private readonly previousHomeChoices: string;
  private connectStartedAt = 0;
  private connectionStage = "websocket.connect";

  constructor(private readonly options: LiveVoiceSessionOptions) {
    this.sessionId = options.sessionId ?? randomUUID();
    const homeChoices = options.home?.references.lastPresented();
    this.previousHomeChoices = homeChoices?.length
      ? `重连前最后一组家居候选数据，按当时的返回顺序排列。用户继续选择时可参考这些引用，后续工具返回的候选优先。\n${JSON.stringify(homeChoices)}`
      : "";
    this.purpose = options.purpose ?? "conversation";
    this.turns = new VoiceTurnController(options.protocol.turnSemantics);
    this.muted = Boolean(options.initialMuted);
    this.conversationLanguage = options.initialLanguage;
    this.contextNote = (options.initialContextNote ?? "").trim();
    this.pluginContextNote = (options.initialPluginContext ?? "").trim();
    this.transport = new NativeRealtimeTransport({
      protocol: options.protocol,
      voiceId: options.voiceId,
      purpose: this.purpose,
      sessionId: this.sessionId,
      fromWakeWord: options.fromWakeWord,
      tracer: options.tracer,
      connect: options.connect,
      stage: (stage) => {
        this.connectionStage = stage;
      },
      onEvent: (event) => this.handleEvent(event),
      onInterrupt: () => this.applyInterrupt(),
      onMute: (value) => this.applyMute(value),
    });
    this.agent = new RealtimeAgent({
      name: "LULU",
      instructions: this.renderInstructions(),
      tools: this.buildSessionTools(options.pluginVoiceTools),
    });
    this.session = new RealtimeSession(this.agent, {
      transport: this.transport,
      tracingDisabled: true,
    });
    this.session.on("error", ({ error }) => {
      const stage =
        error && typeof error === "object" && "stage" in error
          ? String(error.stage)
          : "sdk.session";
      this.failWithCause(stage, error);
    });
    this.session.on("agent_tool_start", () => {
      this.toolsRunning++;
      this.applyTurnInput({ kind: "tools-started" });
    });
    this.session.on("agent_tool_end", () => {
      if (this.disposed) return;
      this.toolsRunning--;
      if (this.turns.turnActivity !== "user_speaking") {
        this.silenceSince = Date.now();
      }
      this.applyTurnInput({ kind: "tools-ended" });
    });
    this.session.on("history_updated", (history) =>
      this.publishHistory(history),
    );
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  get sessionPurpose(): "conversation" | "preview" {
    return this.purpose;
  }

  get isMuted(): boolean {
    return this.muted;
  }

  private buildSessionTools(pluginTools?: readonly PluginVoiceTool[]) {
    if (this.purpose === "preview") return [];
    return createVoiceTools(
      {
        sessionId: this.sessionId,
        requestTask: this.options.requestTask,
        taskBridge: this.options.taskBridge,
        home: this.options.home,
        expression: this.options.expression,
        schedule: this.options.schedule,
        pluginTools,
        evaluateToolCall: this.options.evaluateVoiceToolCall,
        redactSecrets: this.options.redactSecrets,
        toolTraceContext: (callId) =>
          this.socket?.getToolTraceContext?.(callId),
      },
      this.options.apiKey,
    );
  }

  private resolveSpokenNotice(
    notice: VoiceProactiveNotice | undefined,
    result: { readonly completed: boolean; readonly interruptedReason?: string },
  ): void {
    if (!notice || !notice.onResult || this.resolvedNoticeCallbacks.has(notice)) return;
    this.resolvedNoticeCallbacks.add(notice);
    try {
      notice.onResult(result);
    } catch {
      // Isolate plugin callback exceptions.
    }
  }

  /** Current-session playable policy; the runtime keeps its own persistent policy. */
  private suppressedByQuietHours(notice: VoiceProactiveNotice): boolean {
    return Boolean(notice.respectQuietHours && this.options.isQuietHoursNow?.());
  }

  enqueueNotice(notice: VoiceProactiveNotice): void {
    if (this.disposed || !notice.spokenText.trim()) {
      this.resolveSpokenNotice(notice, {
        completed: false,
        interruptedReason: this.disposed ? "session_disposed" : "empty_speech",
      });
      return;
    }
    if (this.notices.hasSeen(notice.id)) {
      this.resolveSpokenNotice(notice, {
        completed: false,
        interruptedReason: "duplicate_notice_id",
      });
      return;
    }
    if (this.suppressedByQuietHours(notice)) {
      if (notice.contextNote) {
        this.updateContextNote(notice.contextNote, true);
      }
      if (this.phase !== "speaking" && !this.turns.isResponseInProgress) {
        this.audioPipeline.clearOutput(this.options.audio);
        this.options.onAudioLevel?.(0);
      }
      this.resolveSpokenNotice(notice, {
        completed: false,
        interruptedReason: "quiet_hours_suppressed",
      });
      return;
    }
    if (!this.notices.enqueue(notice)) return;
    if (notice.delivery === "interrupt") {
      const wasAwaitingUnstartedResponse =
        this.turns.turnActivity === "awaiting_reply" &&
        !this.turns.isResponseInProgress &&
        !this.dispatchingNotice;
      if (
        this.phase === "speaking" ||
        this.turns.isResponseInProgress ||
        this.dispatchingNotice ||
        wasAwaitingUnstartedResponse ||
        this.audioPipeline.bufferedOutputBytes > 0 ||
        this.options.audio.status().queuedPlaybackMs > 0
      ) {
        this.applyInterrupt("manual");
      }
      if (wasAwaitingUnstartedResponse) {
        this.applyTurnInput({ kind: "auto-response-cancel-pending" });
      }
      if (!this.turns.isDiscardingOutput && this.turns.turnActivity !== "user_speaking" && this.toolsRunning === 0) {
        this.applyTurnInput({ kind: "resume-waiting" });
        this.flushNoticeIfIdle();
      }
      return;
    }
    this.flushNoticeIfIdle();
  }

  cancelNotice(notice: VoiceProactiveNotice): void {
    const result = { completed: false, interruptedReason: "speech_cancelled" } as const;
    if (this.notices.cancel(notice)) return;
    if (this.activeSpokenNotice !== notice) return;

    this.activeSpokenNotice = undefined;
    if (this.noticeResponseRequested) {
      const responsePending = !this.turns.isResponseInProgress && !this.turns.hasServerResponseDone;
      this.applyInterrupt("manual", { cancelNotice: true, responsePending });
    }
    this.resolveSpokenNotice(notice, result);
    if (!this.turns.isDiscardingOutput && this.turns.turnActivity !== "user_speaking" && this.toolsRunning === 0) {
      this.resumeWaiting();
    }
  }

  takePendingNotices(): VoiceProactiveNotice[] {
    return this.notices.takeAll();
  }

  private requestInstructionSync(stage: string): void {
    this.agent.instructions = this.renderInstructions();
    if (this.socket && this.phase !== "connecting") {
      this.pendingInstructionSync = false;
      void this.syncInstructions().catch((error) => {
        this.failWithCause(stage, error);
      });
    } else {
      // 握手阶段只保留最新一次同步意图，连接 ready 后统一发送。
      this.pendingInstructionSync = true;
      this.pendingInstructionSyncStage = stage;
    }
  }

  updateContextNote(note: string, syncImmediately = false): void {
    if (this.disposed) return;
    const next = note.trim();
    if (next === this.contextNote) return;
    this.contextNote = next;
    if (syncImmediately) {
      this.requestInstructionSync("context.update");
    }
  }

  updatePluginContext(note: string, syncImmediately = false): void {
    if (this.disposed) return;
    const next = note.trim();
    if (next === this.pluginContextNote) return;
    this.pluginContextNote = next;
    if (syncImmediately) {
      this.requestInstructionSync("context.update");
    }
  }

  updatePluginVoiceTools(pluginTools: readonly PluginVoiceTool[], syncImmediately = true): void {
    if (this.disposed || this.purpose === "preview") return;
    this.agent.tools = this.buildSessionTools(pluginTools);
    if (syncImmediately) {
      this.requestInstructionSync("tools.update");
    }
  }

  async open(): Promise<void> {
    if (this.disposed) return;
    this.connectStartedAt = Date.now();
    this.options.tracer?.registerSecret(this.options.apiKey);
    this.publish({
      phase: "connecting",
      error: "",
      transcript: "",
      ...(this.purpose === "conversation" ? { userTranscript: "" } : {}),
      purpose: this.purpose,
      activeVoiceId: this.options.voiceId,
    });
    this.deadlineTimer = setTimeout(() => {
      // 超时沿用当前握手阶段，便于区分 TCP、session create 与 ready 等待。
      this.failWithCause(
        this.connectionStage,
        Object.assign(
          new Error("Voice connection was not ready within 15000ms"),
          { code: "ETIMEDOUT" },
        ),
      );
    }, CONNECT_DEADLINE_MS);

    try {
      if (
        this.purpose === "preview" &&
        this.options.protocol.turnSemantics.previewInput === "prerecorded"
      ) {
        this.connectionStage = "preview.input";
        this.previewPcm = await this.options.previewInput?.();
        if (this.disposed) return;
        if (!this.previewPcm?.length)
          throw new Error("Preview requires its prerecorded 16 kHz PCM input");
      }
      this.pendingInstructionSync = false;
      this.agent.instructions = this.renderInstructions();
      await this.session.connect({ apiKey: this.options.apiKey });
    } catch (error) {
      this.failWithCause(this.connectionStage, error);
    }
  }

  mute(value: boolean): void {
    this.session.mute(value);
  }

  holdIdleFor(durationMs: number): void {
    if (this.disposed || durationMs <= 0) return;
    this.idleHoldUntilMs = Math.max(this.idleHoldUntilMs, Date.now() + durationMs);
    if (this.idleTimer) {
      this.startIdleTimer();
    }
  }

  private applyMute(value: boolean): void {
    if (this.disposed) return;
    this.muted = value;
    if (!value) {
      this.idleHoldUntilMs = 0;
    }
    this.options.audio.setMuted(value);
    if (this.phase !== "listening" && this.phase !== "speaking") {
      return;
    }
    this.audioPipeline.clearCapture();
    this.publish({ muted: value });
    const frame = this.options.protocol.encodeMute(value);
    if (frame) {
      void this.send(frame).catch((error) => {
        this.failWithCause("microphone.mute", error);
      });
    }
  }

  interrupt(trigger: "manual" | "server_vad" = "manual"): void {
    if (trigger === "server_vad") this.applyInterrupt(trigger);
    else this.session.interrupt();
  }

  private applyInterrupt(
    trigger: "manual" | "server_vad" = "manual",
    options?: { cancelNotice?: boolean; responsePending?: boolean },
  ): void {
    if (
      this.disposed ||
      (this.phase !== "listening" && this.phase !== "speaking")
    )
      return;
    this.applyTurnInput({
      kind: "interrupt",
      trigger,
      responsePending: options?.responsePending,
      resumeWhenIdle: !options?.cancelNotice,
    });
  }

  dispose(mode: "graceful" | "immediate"): void {
    if (this.disposed) return;
    this.disposed = true;

    // 先结算所有通知，再关闭底层资源；插件等待的 Promise 不能随 transport 一起悬空。
    if (this.activeSpokenNotice) {
      const active = this.activeSpokenNotice;
      this.activeSpokenNotice = undefined;
      this.resolveSpokenNotice(active, {
        completed: false,
        interruptedReason: "session_disposed",
      });
    }
    this.notices.clear("session_disposed");

    this.clearTimers();
    this.toolsRunning = 0;
    this.transport.shutdown(mode);
    this.session.close();
    this.audioPipeline.clearCapture();
    this.audioPipeline.clearOutput(this.options.audio);
    this.options.onAudioLevel?.(0);
  }

  private previewSample(): string {
    return previewSample(this.options.previewText, this.conversationLanguage);
  }

  private renderInstructions(): string {
    return renderLiveInstructions({
      purpose: this.purpose,
      protocol: this.options.protocol,
      previewText: this.options.previewText,
      language: this.conversationLanguage,
      continuingLanguage: this.continuingLanguage,
      history: this.options.history,
      previousHomeChoices: this.previousHomeChoices,
      pluginContextNote: this.pluginContextNote,
      turnWaterfallNote: this.turnWaterfallNote,
      contextNote: this.contextNote,
    });
  }

  private async syncInstructions(): Promise<void> {
    this.agent.instructions = this.renderInstructions();
    await this.session.updateAgent(this.agent);
    await this.writeQueue;
  }

  private canDispatchNotice(): boolean {
    // WHEN_IDLE 要求连接、turn、工具和本地播放同时空闲；任一项忙时等后续事件再试。
    return (
      !this.disposed &&
      Boolean(this.socket) &&
      !this.dispatchingNotice &&
      this.phase === "listening" &&
      this.turns.turnActivity === "waiting_user" &&
      !this.turns.isResponseInProgress &&
      !this.turns.isDiscardingOutput &&
      this.toolsRunning === 0 &&
      this.audioPipeline.isDrained(this.options.audio)
    );
  }

  private flushNoticeIfIdle(): boolean {
    while (this.canDispatchNotice() && this.notices.size > 0) {
      const notice = this.notices.dequeue()!;
      if (notice.contextNote) {
        this.contextNote = notice.contextNote.trim();
        this.agent.instructions = this.renderInstructions();
      }
      if (this.suppressedByQuietHours(notice)) {
        if (notice.contextNote && this.socket && this.phase !== "connecting") {
          void this.syncInstructions().catch((error) => {
            this.failWithCause("context.update", error);
          });
        }
        this.audioPipeline.clearOutput(this.options.audio);
        this.options.onAudioLevel?.(0);
        this.resolveSpokenNotice(notice, {
          completed: false,
          interruptedReason: "quiet_hours_suppressed",
        });
        continue;
      }
      const frames = this.options.protocol.encodeProactiveSpeech({
        spokenText: notice.spokenText,
        instructions: notice.contextNote ? this.renderInstructions() : undefined,
        verbatim: notice.verbatim,
      });
      if (frames.length === 0) {
        this.resolveSpokenNotice(notice, {
          completed: false,
          interruptedReason: "empty_speech",
        });
        continue;
      }

      this.activeSpokenNotice = notice;
      this.noticeResponseRequested = false;
      this.dispatchingNotice = true;
      this.silenceSince = Date.now();
      this.applyTurnInput({ kind: "notice-started" });

      let speechTriggered = false;
      const delivery = notice.traceContext
        ? this.options.tracer?.start(
            "voice.delivery",
            "span",
            notice.traceContext,
            {
              "langfuse.observation.input": {
                noticeId: notice.id,
                spokenText: notice.spokenText,
                contextNote: notice.contextNote,
                frames,
              },
            },
          )
        : undefined;
      if (delivery) this.socket?.setResponseTraceContext?.(delivery.context);
      void (async () => {
        for (const frame of frames) {
          if (
            this.disposed ||
            this.turns.turnActivity !== "awaiting_reply" ||
            this.turns.isDiscardingOutput ||
            this.resolvedNoticeCallbacks.has(notice)
          ) {
            if (this.activeSpokenNotice === notice) {
              this.activeSpokenNotice = undefined;
            }
            if (
              !this.disposed &&
              !speechTriggered &&
              !notice.onResult &&
              !this.resolvedNoticeCallbacks.has(notice)
            ) {
              this.notices.restore(notice);
            } else {
              this.resolveSpokenNotice(notice, {
                completed: false,
                interruptedReason: this.disposed
                  ? "session_disposed"
                  : "interrupted_during_send",
              });
            }
            delivery?.end({
              "langfuse.observation.output": {
                status: "interrupted",
                speechTriggered,
              },
            });
            if (delivery) this.socket?.setResponseTraceContext?.();
            return;
          }
          const frameType = (frame as { type?: unknown }).type;
          const frameAction = (frame as { action?: unknown }).action;
          if (
            frameType === "speech_text_buffer.commit" ||
            frameType === "conversation.item.create" ||
            frameAction === "session.commentary.append"
          ) {
            speechTriggered = true;
            if (
              this.options.protocol.turnSemantics.proactiveSpeechTranscript ===
              "on-commit"
            ) {
              this.transcript = notice.spokenText.slice(-4096);
              this.transcriptTurnOpen = false;
              this.transcriptResponseId = "";
              this.publish({ transcript: this.transcript });
            }
          }
          if (frame === frames.at(-1)) this.noticeResponseRequested = true;
          await this.send(frame);
        }
        delivery?.end({
          "langfuse.observation.output": {
            status: "sent",
            providerId: this.options.protocol.providerId,
          },
        });
      })()
        .catch((error) => {
          if (this.activeSpokenNotice === notice) {
            this.activeSpokenNotice = undefined;
          }
          this.resolveSpokenNotice(notice, {
            completed: false,
            interruptedReason: "send_failed",
          });
          if (delivery) this.socket?.setResponseTraceContext?.();
          delivery?.end({
            "langfuse.observation.level": "ERROR",
            "langfuse.observation.status_message": String(error),
          });
          this.failWithCause("notice.send", error);
        })
        .finally(() => {
          if (!this.disposed) {
            this.dispatchingNotice = false;
            if (this.turns.turnActivity === "waiting_user") {
              this.flushNoticeIfIdle();
            }
          }
        });
      return true;
    }
    return false;
  }

  private flushStoppedPlayback(
    fallbackResponseId: string,
    fallbackTurnId: string,
  ): void {
    // 先上报已完整播完的 chunk，再上报停止位置，保证 provider 收到单调进度。
    const queuedMs = this.options.audio.status().queuedPlaybackMs;
    const progress = this.audioPipeline.stopProgress(queuedMs);
    for (const chunk of progress.completedChunks) {
      const frame = this.options.protocol.encodePlaybackChunkCompleted?.(chunk);
      if (frame) {
        void this.send(frame).catch(() => {});
      }
    }
    const stoppedResponseId =
      progress.stopped?.responseId || fallbackResponseId;
    const stoppedTurnId = progress.stopped?.turnId || fallbackTurnId;
    const playedMs = progress.stopped?.playedMs ?? 0;
    if (stoppedResponseId || stoppedTurnId) {
      const frame = this.options.protocol.encodePlaybackStopped?.({
        responseId: stoppedResponseId,
        turnId: stoppedTurnId,
        playedMs,
      });
      if (frame) {
        void this.send(frame).catch(() => {});
      }
    }
    this.applyTurnInput({ kind: "audio-done-cleared" });
  }

  private publish(
    patch: Partial<
      Pick<
        VoiceState,
        | "phase"
        | "muted"
        | "transcript"
        | "userTranscript"
        | "purpose"
        | "activeVoiceId"
        | "error"
      >
    >,
  ): void {
    if (this.disposed) return;
    this.options.onStatePatch(patch);
  }

  private fail(message: string, failure?: ReturnType<typeof describeVoiceFailure>): void {
    if (this.disposed) return;
    this.options.onSessionError(message, failure);
  }

  private failWithCause(stage: string, error: unknown): void {
    if (this.disposed) return;
    const failure = describeVoiceFailure(stage, error, this.options.apiKey);
    if (this.socket) {
      this.socket.finalizeSession?.("error", failure);
    } else {
      // 连接尚未建立时没有 observed socket，需手工重建握手 trace 以保留失败上下文。
      const tracer = this.options.tracer ?? NOOP_TRACER;
      const root = tracer.start(
        "voice.session",
        "span",
        {
          traceId: "",
          traceName: "voice.session",
          sessionId: this.sessionId,
        },
        {},
        this.connectStartedAt,
      );
      const attributes = {
        "langfuse.observation.level": "ERROR",
        "langfuse.observation.status_message": failure.message,
        "langfuse.observation.metadata.failureStage": stage,
        "langfuse.observation.metadata.errorCode": failure.code,
        "langfuse.observation.metadata.providerId":
          this.options.protocol.providerId,
        "langfuse.observation.metadata.model": this.options.protocol.model,
      };
      tracer
        .start(
          "realtime.handshake",
          "span",
          root.context,
          {},
          this.connectStartedAt,
        )
        .end(attributes);
      root.end(attributes);
    }
    console.error("Voice session failed", {
      provider: this.options.protocol.providerId,
      ...failure,
    });
    this.fail(
      formatMessage("runtimeVoiceStageFailed", {
        provider: this.options.protocol.providerId,
        stage,
        detail: failure.message,
      }),
      failure,
    );
  }

  private async send(value: unknown): Promise<void> {
    try {
      await this.transport.write(value);
    } catch (error) {
      this.failWithCause(
        this.phase === "connecting" ? "handshake.send" : "websocket.write",
        error,
      );
      throw error;
    }
  }

  private turnContext(): VoiceTurnContext {
    const status = this.options.audio.status();
    return {
      phase: this.phase,
      purpose: this.purpose,
      toolsRunning: this.toolsRunning,
      dispatchingNotice: this.dispatchingNotice,
      hasActiveNotice: Boolean(this.activeSpokenNotice),
      bufferedOutputBytes: this.audioPipeline.bufferedOutputBytes,
      queuedPlaybackMs: status.queuedPlaybackMs,
    };
  }

  private applyTurnInput(input: VoiceTurnInput): void {
    const result = this.turns.dispatch(input, this.turnContext());
    void this.applyTurnEffects(result.effects);
  }

  private async applyTurnEffects(
    effects: readonly VoiceTurnEffect[],
  ): Promise<void> {
    for (const effect of effects) {
      switch (effect.kind) {
        case "interrupt": {
          const queuedMs = this.options.audio.status().queuedPlaybackMs;
          const playback = this.audioPipeline.playedPosition(queuedMs);
          this.transport.cancelResponse(effect.responseId);
          this.flushStoppedPlayback(effect.responseId, effect.turnId);
          const frames = this.options.protocol.encodeInterrupt({
            trigger: effect.trigger,
            responseId: effect.responseId,
            turnId: effect.turnId,
            responseInProgress: effect.responseInProgress,
            cancelEventId: effect.cancelEventId,
            playback,
          });
          for (const frame of frames) {
            void this.send(frame).catch((error) => {
              this.failWithCause("response.interrupt", error);
            });
          }
          break;
        }
        case "flush-stopped-playback":
          this.flushStoppedPlayback(effect.responseId, effect.turnId);
          break;
        case "clear-playback":
          this.audioPipeline.clearOutput(this.options.audio);
          this.options.onAudioLevel?.(0);
          break;
        case "clear-transcript":
          this.transcript = "";
          this.transcriptTurnOpen = false;
          this.transcriptResponseId = "";
          this.publish({ transcript: "" });
          break;
        case "set-listening":
          this.phase = "listening";
          this.publish({ phase: "listening" });
          break;
        case "enter-speaking":
          this.pauseTurnTimers();
          this.phase = "speaking";
          this.publish({ phase: "speaking" });
          break;
        case "track-audio-item":
          this.audioPipeline.trackAudioItem(effect.itemId, effect.contentIndex);
          break;
        case "append-audio": {
          const event = effect.event;
          const activeTurnId = event.turnId ?? this.turns.currentTurnId;
          const result = event.pcmBytes
            ? this.audioPipeline.appendOutputPcm(
                event.pcmBytes,
                event.itemId,
                event.contentIndex,
                {
                  responseId: event.responseId,
                  turnId: activeTurnId,
                  chunkId: event.chunkId,
                },
              )
            : this.audioPipeline.appendOutputBase64(
                event.pcmBase64,
                event.itemId,
                event.contentIndex,
                {
                  responseId: event.responseId,
                  turnId: activeTurnId,
                  chunkId: event.chunkId,
                },
              );
          if (result === "overflow") {
            this.interrupt();
            this.publish({
              error: formatMessage("runtimePlaybackStoppedBecauseTheReplyWasTooLong"),
            });
          }
          break;
        }
        case "playback-completed": {
          const frame =
            this.options.protocol.encodePlaybackCompleted?.(effect.turn);
          if (frame) {
            void this.send(frame).catch((error) => {
              this.failWithCause("playback.completed", error);
            });
          }
          break;
        }
        case "finish-notice": {
          const notice = this.activeSpokenNotice;
          if (!notice) break;
          this.activeSpokenNotice = undefined;
          this.resolveSpokenNotice(notice, {
            completed: effect.completed,
            ...(effect.reason ? { interruptedReason: effect.reason } : {}),
          });
          break;
        }
        case "complete-session":
          await this.writeQueue;
          if (!this.disposed) this.options.onSessionComplete();
          break;
        case "fail-preview":
          this.failWithCause(effect.stage, {
            message: effect.message,
            code: effect.code,
            responseId: effect.responseId,
            turnId: effect.turnId,
          });
          break;
        case "pause-timers":
          this.pauseTurnTimers();
          break;
        case "start-awaiting-timer":
          this.startAwaitingTimer();
          break;
        case "resume-waiting":
          if (effect.resetSilence) this.silenceSince = Date.now();
          this.resumeWaiting();
          break;
        case "start-cancel-deadline":
          if (this.deadlineTimer) clearTimeout(this.deadlineTimer);
          this.deadlineTimer = setTimeout(() => {
            this.failWithCause("response.interrupt", {
              code: "ETIMEDOUT",
              message: effect.waitForResponseIds
                ? "The voice provider did not provide response and turn identifiers before the interruption deadline"
                : "The voice provider did not acknowledge the interruption before the deadline",
            });
          }, CANCEL_ACK_DEADLINE_MS);
          break;
        case "clear-cancel-deadline":
          if (this.deadlineTimer) clearTimeout(this.deadlineTimer);
          this.deadlineTimer = undefined;
          break;
      }
    }
  }

  private async handleSessionReady(): Promise<boolean> {
    if (this.phase !== "connecting") return false;
    if (this.deadlineTimer) clearTimeout(this.deadlineTimer);
    this.deadlineTimer = undefined;
    const audio = this.options.audio;
    try {
      const status = audio.status();
      if (status.errorCode) throw nativeAudioFailure(status);
      if (this.purpose === "preview") {
        if (status.state !== "running") audio.start(false);
      } else {
        audio.setCaptureMode("conversation");
        audio.setMuted(this.muted);
        audio.playReadyCue();
      }
    } catch (error) {
      const status = audio.status();
      this.failWithCause(
        "audio.start",
        status.errorCode ? nativeAudioFailure(status) : error,
      );
      return true;
    }
    if (this.purpose === "preview") {
      const sample = this.previewSample();
      const previewFrames = this.options.protocol.encodePreviewSpeech
        ? this.options.protocol.encodePreviewSpeech(sample)
        : this.options.protocol.encodeProactiveSpeech({ spokenText: sample });
      this.applyTurnInput({ kind: "preview-started" });
      this.phase = "speaking";
      this.muted = true;
      this.transcript = sample;
      this.publish({
        phase: "speaking",
        muted: false,
        transcript: sample,
        purpose: "preview",
        activeVoiceId: this.options.voiceId,
      });
      for (const frame of previewFrames) {
        await this.send(frame);
      }
      this.tick();
      return true;
    }
    this.applyTurnInput({ kind: "conversation-ready" });
    this.silenceSince = Date.now();
    this.phase = "listening";
    if (
      this.muted ||
      this.options.protocol.turnSemantics.readyMicState === "always"
    ) {
      const micFrame = this.options.protocol.encodeMute(this.muted);
      if (micFrame) {
        await this.send(micFrame);
      }
    }
    this.publish({
      phase: "listening",
      muted: this.muted,
      purpose: "conversation",
      activeVoiceId: this.options.voiceId,
    });
    if (this.pendingInstructionSync) {
      const syncStage = this.pendingInstructionSyncStage;
      this.pendingInstructionSync = false;
      try {
        await this.syncInstructions();
      } catch (error) {
        this.failWithCause(syncStage, error);
        return true;
      }
      if (this.disposed) return true;
    }
    if (!this.flushNoticeIfIdle()) {
      this.startIdleTimer();
    }
    this.tick();
    return true;
  }

  private async handleUserSpeechStopped(
    normalized: Extract<NormalizedRealtimeEvent, { kind: "user_speech_stopped" }>,
  ): Promise<boolean> {
    this.options.onConversationActivity?.();
    if (normalized.transcript && normalized.transcript.trim()) {
      this.currentUtteranceTranscript = normalized.transcript.trim().slice(-1024);
      this.userTranscript = this.currentUtteranceTranscript;
      this.publish({ userTranscript: this.userTranscript });
    }
    if (
      this.purpose !== "conversation" ||
      normalized.transcriptionFinal !== true
    ) {
      return true;
    }
    const isDuplicateItem = Boolean(
      normalized.itemId && normalized.itemId === this.lastEvaluatedItemId,
    );
    if (isDuplicateItem) return true;
    if (normalized.itemId) {
      this.lastEvaluatedItemId = normalized.itemId;
    }
    if (this.evaluatedUtteranceSeq === this.utteranceSeq) {
      ++this.utteranceSeq;
    }
    const utterance = this.currentUtteranceTranscript;
    if (!utterance || this.evaluatedUtteranceSeq === this.utteranceSeq) {
      return true;
    }
    const seq = this.utteranceSeq;
    this.evaluatedUtteranceSeq = seq;
    if (this.options.evaluateVoiceUserTurn) {
      const guard = await this.options.evaluateVoiceUserTurn(utterance);
      // guard 异步执行期间用户可能已开始下一句；旧判断不得改写新回合。
      if (this.disposed || seq !== this.utteranceSeq) return false;
      if (guard) {
        if (this.turnWaterfallNote) {
          this.turnWaterfallNote = "";
          void this.syncInstructions().catch((error) => {
            this.failWithCause("context.update", error);
          });
        }
        const hadActiveResponse =
          this.turns.isResponseInProgress ||
          this.phase === "speaking" ||
          this.audioPipeline.bufferedOutputBytes > 0 ||
          this.options.audio.status().queuedPlaybackMs > 0;
        const spokenReply = guard.spokenReply?.trim();
        this.silenceSince = Date.now();
        this.applyTurnInput({
          kind: "guard-triggered",
          hadActiveResponse,
          hasSpokenReply: Boolean(spokenReply),
        });
        this.applyInterrupt("manual");
        if (spokenReply) {
          this.enqueueNotice({
            id: `guard_${randomUUID()}`,
            spokenText: spokenReply,
            delivery: "interrupt",
          });
        } else if (
          !this.turns.isDiscardingOutput &&
          this.toolsRunning === 0
        ) {
          this.resumeWaiting();
        }
        return false;
      }
    }
    if (this.options.assembleVoiceTurn) {
      const draft = await this.options.assembleVoiceTurn(utterance);
      // waterfall context 只对触发它的那句有效；过期结果直接丢弃。
      if (this.disposed || seq !== this.utteranceSeq) return false;
      const nextWaterfall = draft.contextBlocks
        .map((block) => block.text.trim())
        .filter(Boolean)
        .join("\n");
      if (nextWaterfall !== this.turnWaterfallNote) {
        this.turnWaterfallNote = nextWaterfall;
        await this.syncInstructions();
        if (this.disposed || seq !== this.utteranceSeq) return false;
      }
    }
    return true;
  }

  private async handleEvent(
    normalized: NormalizedRealtimeEvent,
  ): Promise<boolean> {
    if (
      this.disposed ||
      (this.previewPcm && normalized.kind.startsWith("user_"))
    )
      return false;

    if (normalized.kind === "user_speech_started") {
      this.options.onUserSpeechStarted?.();
    }

    if (normalized.kind === "session_ready") {
      return this.handleSessionReady();
    }

    if (
      normalized.kind === "user_speech_started" ||
      normalized.kind === "user_transcription_started"
    ) {
      if (
        normalized.kind === "user_speech_started" ||
        this.turns.turnActivity !== "user_speaking"
      ) {
        ++this.utteranceSeq;
        this.currentUtteranceTranscript = "";
        if (this.turnWaterfallNote) {
          this.turnWaterfallNote = "";
          void this.syncInstructions().catch((error) => {
            this.failWithCause("context.update", error);
          });
        }
      }
    }

    const wasUserSpeaking = this.turns.turnActivity === "user_speaking";
    if (normalized.kind === "user_speech_stopped") {
      if (!(await this.handleUserSpeechStopped(normalized))) return false;
    }
    if (normalized.kind === "user_speech_stopped" && wasUserSpeaking) {
      this.silenceSince = Date.now();
    }
    if (
      normalized.kind === "user_transcription_failed" &&
      wasUserSpeaking
    ) {
      this.silenceSince = Date.now();
    }

    const result = this.turns.dispatch(
      { kind: "event", event: normalized },
      this.turnContext(),
    );
    await this.applyTurnEffects(result.effects);
    if (!result.accepted) return false;

    if (normalized.kind === "text_delta") {
      if (
        !this.transcriptTurnOpen ||
        (normalized.responseId &&
          this.transcriptResponseId &&
          normalized.responseId !== this.transcriptResponseId)
      ) {
        this.transcript = "";
        this.transcriptTurnOpen = true;
        this.transcriptResponseId = normalized.responseId;
      }
      this.transcript = normalized.snapshot
        ? normalized.delta.slice(-4096)
        : (this.transcript + normalized.delta).slice(-4096);
      this.publish({ transcript: this.transcript });
    } else if (normalized.kind === "text_done") {
      this.transcript = String(normalized.text ?? this.transcript).slice(-4096);
      this.transcriptTurnOpen = false;
      this.transcriptResponseId = normalized.responseId;
      this.publish({ transcript: this.transcript });
      const language = replyTextLanguage(
        this.transcript,
        this.conversationLanguage,
      );
      if (language !== this.conversationLanguage) {
        this.conversationLanguage = language;
        this.continuingLanguage = true;
        await this.syncInstructions();
      }
    } else if (normalized.kind === "user_transcription_update") {
      this.userTranscript = normalized.text.slice(-1024);
      this.currentUtteranceTranscript = normalized.text.trim().slice(-1024);
      this.publish({ userTranscript: this.userTranscript });
    } else if (normalized.kind === "response_cancelled") {
      if (normalized.text) {
        this.transcript = normalized.text.slice(-4096);
        this.transcriptTurnOpen = false;
        this.transcriptResponseId = normalized.responseId;
        this.publish({ transcript: this.transcript });
      }
    }
    return true;
  }
  private async sendAudio(frame: Uint8Array): Promise<void> {
    this.session.sendAudio(Uint8Array.from(frame).buffer);
    await this.writeQueue;
  }

  private publishHistory(history: RealtimeItem[]): void {
    if (this.disposed) return;
    this.options.onConversation?.(conversationHistory(history));
  }

  private tick(): void {
    // 本类只允许一条 tick 链：直接调用 tick()（连接就绪、用户停止说话）时，
    // 先取消已排的下一拍，避免定时器和直接调用各带出一条并行链。
    if (this.tickTimer) clearTimeout(this.tickTimer);
    this.tickTimer = undefined;
    if (this.disposed) return;
    this.tickStartedAt = Date.now();
    try {
      const status = this.options.audio.status();
      if (status.state !== "running") {
        throw nativeAudioFailure(status);
      }
      const { peakLevel, drained, completedChunks } = this.audioPipeline.step(
        this.options.audio,
        this.purpose === "preview" ? true : this.muted,
      );
      this.options.onAudioLevel?.(peakLevel);
      for (const chunk of completedChunks) {
        const frame =
          this.options.protocol.encodePlaybackChunkCompleted?.(chunk);
        if (frame) {
          void this.send(frame).catch((error) =>
            this.failWithCause("playback.chunk.completed", error),
          );
        }
      }

      if (
        ((this.purpose !== "preview" && !this.muted) || this.previewPcm) &&
        !this.audioWriting
      ) {
      // 同一时刻只允许一帧上行音频在写队列中，防止原生 socket 积压。
        this.audioWriting = true;
        const captureFrame = this.previewPcm
          ? this.previewOffset < this.previewPcm.length
            ? this.previewPcm.subarray(
                this.previewOffset,
                (this.previewOffset += 640),
              )
            : new Uint8Array(640)
          : this.audioPipeline.shiftCaptureOrSilence();
        void this.sendAudio(captureFrame)
          .catch((error) => {
            this.failWithCause("audio.append", error);
          })
          .finally(() => {
            if (!this.disposed) this.audioWriting = false;
          });
      }

      // 服务端音频流结束与本地硬件排空是两个独立条件；同时满足才算播放完成。
      if (this.phase === "speaking" && this.turns.isOutputStreamDone && drained) {
        const doneTurn = this.turns.pendingAudioDoneTurn ?? {
          responseId: this.turns.currentResponseId,
          turnId: this.turns.currentTurnId,
        };
        if (doneTurn.responseId || doneTurn.turnId) {
          const frame =
            this.options.protocol.encodePlaybackCompleted?.(doneTurn);
          if (frame) {
            void this.send(frame).catch((error) =>
              this.failWithCause("playback.completed", error),
            );
          }
        }
        this.applyTurnInput({ kind: "audio-done-cleared" });
        if (this.purpose === "preview") {
          this.applyTurnInput({ kind: "preview-playback-drained" });
          if (this.turns.isPreviewComplete) return;
          this.scheduleTick();
          return;
        }
        this.silenceSince = Date.now();
        this.applyTurnInput({ kind: "playback-drained" });
      }

      this.scheduleTick();
    } catch (error) {
      const status = this.options.audio.status();
      const detail = error instanceof Error ? error.message : String(error);
      const cause = status.errorCode && status.error && detail.includes(status.error)
        ? nativeAudioFailure(status)
        : error;
      this.failWithCause("audio.pipeline", cause);
    }
  }

  /**
   * 一步的等待时间 = 固定间隔 − 本拍已耗时 − 上一拍迟到量。
   *
   * `setTimeout(fn, 20)` 实际总晚 ε 触发，单看这一拍无关紧要，但每拍都重新
   * 从触发时刻起算 20ms 就会把 ε 累加成 >20ms 的平均步进。采集端恒定每 20ms
   * 产一帧、上行每拍只取一帧，步进偏大就会持续积压，约几秒后 500ms 环形缓冲
   * 开始丢最老帧。记录上一拍的迟到量并在下一拍扣回，平均步进回到 20ms。
   */
  private scheduleTick(): void {
    if (this.disposed) return;
    const debt = this.tickDebtMs;
    this.tickDebtMs = 0;
    const elapsed = Date.now() - this.tickStartedAt;
    const wait = Math.max(0, TICK_INTERVAL_MS - elapsed - Math.min(TICK_INTERVAL_MS, debt));
    const dueAt = Date.now() + wait;
    this.tickTimer = setTimeout(() => {
      this.tickDebtMs = Math.max(0, Date.now() - dueAt);
      this.tick();
    }, wait);
  }

  private pauseTurnTimers(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.awaitingTimer) clearTimeout(this.awaitingTimer);
    this.idleTimer = undefined;
    this.awaitingTimer = undefined;
  }

  private startIdleTimer(): void {
    this.pauseTurnTimers();
    this.idleTimer = setTimeout(() => {
      if (
        !this.disposed &&
        this.turns.turnActivity === "waiting_user" &&
        this.toolsRunning === 0 &&
        this.notices.size === 0
      ) {
        this.options.onSessionComplete();
      }
    }, this.remainingSilenceMs());
  }

  private startAwaitingTimer(): void {
    if (this.awaitingTimer) clearTimeout(this.awaitingTimer);
    this.awaitingTimer = setTimeout(() => {
      if (
        !this.disposed &&
        this.turns.turnActivity === "awaiting_reply" &&
        this.toolsRunning === 0 &&
        this.phase === "listening"
      ) {
        if (this.notices.size > 0) {
          this.silenceSince = Date.now();
          this.resumeWaiting();
          return;
        }
        this.options.onSessionComplete();
      }
    }, this.remainingSilenceMs());
  }

  private remainingSilenceMs(): number {
    // 普通 idle 与显式 hold 取较晚者；负值在下一次 timer 触发时立即到期。
    const sinceSilence = IDLE_SLEEP_MS - (Date.now() - this.silenceSince);
    const untilHold = this.idleHoldUntilMs - Date.now();
    return Math.max(0, sinceSilence, untilHold);
  }

  private resumeWaiting(): void {
    this.applyTurnInput({ kind: "resume-waiting" });
    if (this.flushNoticeIfIdle()) return;
    this.startIdleTimer();
  }

  private clearTimers(): void {
    for (const timer of [
      this.tickTimer,
      this.deadlineTimer,
      this.idleTimer,
      this.awaitingTimer,
    ]) {
      if (timer) clearTimeout(timer);
    }
    this.tickTimer = undefined;
    this.tickStartedAt = 0;
    this.tickDebtMs = 0;
    this.deadlineTimer = undefined;
    this.idleTimer = undefined;
    this.awaitingTimer = undefined;
  }
}
