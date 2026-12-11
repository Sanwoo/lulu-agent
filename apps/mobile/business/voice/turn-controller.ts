import { randomUUID } from "node:crypto";
import type {
  NormalizedRealtimeEvent,
  RealtimeTurnSemantics,
} from "./protocol.js";

export type VoiceTurnActivity =
  | "waiting_user"
  | "user_speaking"
  | "awaiting_reply";

export interface VoiceTurnContext {
  phase: "connecting" | "listening" | "speaking";
  purpose: "conversation" | "preview";
  toolsRunning: number;
  dispatchingNotice: boolean;
  hasActiveNotice: boolean;
  bufferedOutputBytes: number;
  queuedPlaybackMs: number;
}

type AudioDeltaEvent = Extract<NormalizedRealtimeEvent, { kind: "audio_delta" }>;
type PlaybackTurn = { responseId: string; turnId: string };

export type VoiceTurnInput =
  | {
      kind: "event";
      event: NormalizedRealtimeEvent;
    }
  | {
      kind: "interrupt";
      trigger: "manual" | "server_vad";
      responsePending?: boolean;
      resumeWhenIdle?: boolean;
    }
  | { kind: "notice-started" }
  | { kind: "tools-started" }
  | { kind: "tools-ended" }
  | {
      kind: "guard-triggered";
      hadActiveResponse: boolean;
      hasSpokenReply: boolean;
    }
  | { kind: "conversation-ready" }
  | { kind: "preview-started" }
  | { kind: "preview-playback-drained" }
  | { kind: "playback-drained" }
  | { kind: "resume-waiting"; resetSilence?: boolean }
  | { kind: "auto-response-cancel-pending" }
  | { kind: "audio-done-cleared" };

export type VoiceTurnEffect =
  | {
      kind: "interrupt";
      trigger: "manual" | "server_vad";
      responseId: string;
      turnId: string;
      responseInProgress: boolean;
      cancelEventId?: string;
    }
  | {
      kind: "flush-stopped-playback";
      responseId: string;
      turnId: string;
    }
  | { kind: "clear-playback" }
  | { kind: "clear-transcript" }
  | { kind: "set-listening" }
  | { kind: "enter-speaking"; responseId: string }
  | {
      kind: "track-audio-item";
      itemId?: string;
      contentIndex?: number;
    }
  | { kind: "append-audio"; event: AudioDeltaEvent }
  | { kind: "playback-completed"; turn: PlaybackTurn }
  | {
      kind: "finish-notice";
      completed: boolean;
      reason?: string;
    }
  | { kind: "complete-session" }
  | {
      kind: "fail-preview";
      stage: string;
      message: string;
      code?: string;
      responseId?: string;
      turnId?: string;
    }
  | { kind: "pause-timers" }
  | { kind: "start-awaiting-timer" }
  | { kind: "resume-waiting"; resetSilence?: boolean }
  | { kind: "start-cancel-deadline"; waitForResponseIds: boolean }
  | { kind: "clear-cancel-deadline" };

export interface VoiceTurnResult {
  accepted: boolean;
  effects: VoiceTurnEffect[];
}

/**
 * Owns the response/turn ledger for one live voice session. The session still
 * executes audio, UI, timer and socket effects, while provider differences come
 * only from the adapter's `turnSemantics`.
 */
export class VoiceTurnController {
  private activity: VoiceTurnActivity = "waiting_user";
  private pendingAutoResponseCancel = false;
  // 打断后屏蔽旧 response 的迟到输出，直到 provider 给出取消/音频边界结算。
  private discardOutput = false;
  private cancelTargetResponseId = "";
  private readonly settledCancelEventIds = new Set<string>();
  private responseId = "";
  private turnId = "";
  private audioDoneTurn?: PlaybackTurn;
  private cancelledResponses = new Set<string>();
  private responseInProgress = false;
  private serverResponseDone = false;
  private cancelEventId = "";
  private audioStartedResponseId = "";
  private outputStreamDone = false;
  private previewPlaybackDrained = false;
  private previewCompleted = false;
  private toolCallResponseIds = new Set<string>();

  constructor(private readonly semantics: RealtimeTurnSemantics) {}

  get turnActivity(): VoiceTurnActivity {
    return this.activity;
  }

  get currentResponseId(): string {
    return this.responseId;
  }

  get currentTurnId(): string {
    return this.turnId;
  }

  get isResponseInProgress(): boolean {
    return this.responseInProgress;
  }

  get hasServerResponseDone(): boolean {
    return this.serverResponseDone;
  }

  get isDiscardingOutput(): boolean {
    return this.discardOutput;
  }

  get isOutputStreamDone(): boolean {
    return this.outputStreamDone;
  }

  get pendingAudioDoneTurn(): PlaybackTurn | undefined {
    return this.audioDoneTurn;
  }

  get isPreviewComplete(): boolean {
    return this.previewCompleted;
  }

  dispatch(input: VoiceTurnInput, context: VoiceTurnContext): VoiceTurnResult {
    const effects: VoiceTurnEffect[] = [];
    if (input.kind === "event") {
      return this.dispatchEvent(input.event, context, effects);
    }
    if (input.kind === "interrupt") {
      this.interrupt(
        input.trigger,
        context,
        effects,
        Boolean(input.responsePending),
        input.resumeWhenIdle !== false,
      );
      return { accepted: true, effects };
    }
    if (input.kind === "notice-started") {
      this.serverResponseDone = false;
      this.responseId = "";
      this.turnId = "";
      this.pendingAutoResponseCancel = false;
      this.activity = "awaiting_reply";
      effects.push({ kind: "pause-timers" }, { kind: "start-awaiting-timer" });
      return { accepted: true, effects };
    }
    if (input.kind === "tools-started") {
      effects.push({ kind: "pause-timers" });
      return { accepted: true, effects };
    }
    if (input.kind === "tools-ended") {
      if (this.activity !== "user_speaking") {
        this.activity = "awaiting_reply";
        effects.push({ kind: "start-awaiting-timer" });
      }
      return { accepted: true, effects };
    }
    if (input.kind === "guard-triggered") {
      this.activity = "waiting_user";
      this.pendingAutoResponseCancel =
        !input.hadActiveResponse && !input.hasSpokenReply;
      return { accepted: true, effects };
    }
    if (input.kind === "conversation-ready") {
      this.activity = "waiting_user";
      this.resetResponse();
      return { accepted: true, effects };
    }
    if (input.kind === "preview-started") {
      this.previewPlaybackDrained = false;
      this.previewCompleted = false;
      this.responseInProgress = true;
      this.serverResponseDone = false;
      this.outputStreamDone = false;
      return { accepted: true, effects };
    }
    if (input.kind === "preview-playback-drained") {
      if (this.previewCompleted) return { accepted: false, effects };
      this.previewPlaybackDrained = true;
      this.outputStreamDone = false;
      this.completePreviewIfReady(effects);
      return { accepted: true, effects };
    }
    if (input.kind === "playback-drained") {
      this.outputStreamDone = false;
      this.serverResponseDone = false;
      this.responseInProgress = false;
      this.responseId = "";
      this.turnId = "";
      if (context.hasActiveNotice) {
        effects.push({ kind: "finish-notice", completed: true });
      }
      effects.push({ kind: "set-listening" });
      if (this.activity !== "user_speaking" && context.toolsRunning === 0) {
        this.activity = "waiting_user";
        effects.push({ kind: "resume-waiting" });
      }
      return { accepted: true, effects };
    }
    if (input.kind === "resume-waiting") {
      this.activity = "waiting_user";
      return { accepted: true, effects };
    }
    if (input.kind === "auto-response-cancel-pending") {
      this.pendingAutoResponseCancel = true;
      return { accepted: true, effects };
    }
    if (input.kind === "audio-done-cleared") {
      this.audioDoneTurn = undefined;
      return { accepted: true, effects };
    }
    return { accepted: true, effects };
  }

  private dispatchEvent(
    event: NormalizedRealtimeEvent,
    context: VoiceTurnContext,
    effects: VoiceTurnEffect[],
  ): VoiceTurnResult {
    const responseId =
      ("responseId" in event ? event.responseId : "") ?? "";
    if (!this.cancellationAppliesTo(responseId)) {
      return { accepted: false, effects };
    }
    if (
      responseId &&
      this.cancelledResponses.has(responseId) &&
      (!this.discardOutput || responseId !== this.responseId)
    ) {
      return { accepted: false, effects };
    }
    if ("turnId" in event && event.turnId) {
      this.turnId = event.turnId;
    }

    if (
      this.discardOutput &&
      this.semantics.interrupt.settle === "audio-boundary"
    ) {
      // 该 provider 按音频边界结算取消：收到 audio_stop 直接收尾；若先收到新一轮音频帧则补报已播进度并立即结算取消。
      if (event.kind === "audio_stop") {
        this.finishCancellation(responseId, context, effects);
        return { accepted: false, effects };
      }
      if (event.kind === "audio_started" || event.kind === "audio_delta") {
        if (responseId && this.turnId) {
          effects.push({
            kind: "flush-stopped-playback",
            responseId,
            turnId: this.turnId,
          });
          this.finishCancellation(responseId, context, effects);
        }
        return { accepted: false, effects };
      }
    }

    if (event.kind === "response_cancelled") {
      return this.handleResponseCancelled(
        event,
        responseId,
        context,
        effects,
      );
    }
    if (event.kind === "response_done" && this.discardOutput) {
      this.finishCancellation(responseId, context, effects);
      return { accepted: false, effects };
    }
    if (
      this.discardOutput &&
      !responseId &&
      this.isResponseOutputEvent(event)
    ) {
      return { accepted: false, effects };
    }
    if (this.isCancelNotActive(event)) {
      if (event.clientEventId === this.cancelEventId) {
        this.finishCancellation(this.responseId, context, effects);
        return { accepted: false, effects };
      }
      if (
        event.clientEventId &&
        this.settledCancelEventIds.has(event.clientEventId)
      ) {
        return { accepted: false, effects };
      }
    }
    if (responseId) {
      if (this.discardOutput) return { accepted: false, effects };
      this.responseId = responseId;
    }

    if (event.kind === "response_started") {
      if (this.interruptPendingAutoResponse(responseId, context, effects)) {
        return { accepted: false, effects };
      }
      this.responseInProgress = true;
      this.serverResponseDone = false;
    } else if (event.kind === "audio_started") {
      if (this.interruptPendingAutoResponse(responseId, context, effects)) {
        return { accepted: false, effects };
      }
      this.responseInProgress = true;
      this.serverResponseDone = false;
      effects.push(
        {
          kind: "track-audio-item",
          itemId: event.itemId,
          contentIndex: event.contentIndex,
        },
        { kind: "enter-speaking", responseId },
      );
      this.enterSpeaking(responseId);
    } else if (event.kind === "audio_delta" && !this.discardOutput) {
      if (this.interruptPendingAutoResponse(responseId, context, effects)) {
        return { accepted: false, effects };
      }
      this.responseInProgress = true;
      this.serverResponseDone = false;
      if (
        this.audioStartedResponseId !== responseId ||
        context.phase !== "speaking"
      ) {
        effects.push({ kind: "enter-speaking", responseId });
        this.enterSpeaking(responseId);
      }
      effects.push({ kind: "append-audio", event });
    } else if (event.kind === "audio_done") {
      // 服务端流结束不代表本地队列已播完；先记下 turn，交给 session 的 tick 收尾。
      this.outputStreamDone = true;
      this.audioDoneTurn = {
        responseId: responseId || this.responseId,
        turnId: event.turnId || this.turnId,
      };
      if (
        context.phase !== "speaking" &&
        context.bufferedOutputBytes === 0 &&
        context.queuedPlaybackMs <= 0
      ) {
        const doneTurn = this.audioDoneTurn;
        this.audioDoneTurn = undefined;
        if (doneTurn.responseId || doneTurn.turnId) {
          effects.push({ kind: "playback-completed", turn: doneTurn });
        }
      }
    } else if (event.kind === "audio_stop") {
      if (context.hasActiveNotice) {
        effects.push({
          kind: "finish-notice",
          completed: false,
          reason: "audio_stop",
        });
      }
      if (context.purpose === "preview") {
        effects.push({
          kind: "fail-preview",
          stage: "provider.audio_stop",
          message: event.reason || "Provider stopped preview audio",
          code: event.reason,
          responseId,
          turnId: event.turnId ?? this.turnId,
        });
        return { accepted: false, effects };
      }
      effects.push({
        kind: "flush-stopped-playback",
        responseId: responseId || this.responseId,
        turnId: event.turnId || this.turnId,
      });
      this.outputStreamDone = false;
      this.responseInProgress = false;
      this.serverResponseDone = false;
      effects.push({ kind: "clear-playback" });
      if (context.phase === "speaking") {
        effects.push({ kind: "set-listening" });
      }
    } else if (event.kind === "text_delta" || event.kind === "text_done") {
      // Transcript rendering stays in the session; it is not turn state.
    } else if (
      event.kind === "user_speech_started" ||
      event.kind === "user_transcription_started"
    ) {
      if (
        event.kind === "user_speech_started" ||
        this.activity !== "user_speaking"
      ) {
        this.pendingAutoResponseCancel = false;
      }
      this.activity = "user_speaking";
      effects.push({ kind: "pause-timers" });
      if (
        this.semantics.userSpeechInterruptsPlayback &&
        (context.phase === "speaking" ||
          context.bufferedOutputBytes > 0 ||
          Boolean(this.responseId))
      ) {
        this.interrupt("server_vad", context, effects, false, true);
      }
    } else if (event.kind === "user_transcription_update") {
      // User transcript rendering stays in the session.
    } else if (event.kind === "user_speech_stopped") {
      if (this.activity === "user_speaking") {
        this.activity = "awaiting_reply";
        effects.push({ kind: "pause-timers" }, { kind: "start-awaiting-timer" });
      }
    } else if (event.kind === "user_transcription_failed") {
      if (
        context.phase !== "speaking" &&
        context.toolsRunning === 0 &&
        !context.dispatchingNotice
      ) {
        this.activity = "waiting_user";
        effects.push({ kind: "resume-waiting" });
      }
    } else if (event.kind === "response_done") {
      return this.handleResponseDone(event, responseId, context, effects);
    } else if (event.kind === "tool_calls") {
      if (responseId) {
        if (this.toolCallResponseIds.size >= 128) {
          const oldest = this.toolCallResponseIds.values().next().value;
          if (oldest !== undefined) this.toolCallResponseIds.delete(oldest);
        }
        this.toolCallResponseIds.add(responseId);
      }
      if (this.activity === "waiting_user") {
        this.activity = "awaiting_reply";
      }
      // 工具执行与续答属于同一逻辑回合，期间不能启动 idle 休眠。
      effects.push({ kind: "pause-timers" });
    } else if (event.kind === "error") {
      // SDK forwards the provider's original failure to the App.
    }
    return { accepted: true, effects };
  }

  private handleResponseCancelled(
    event: Extract<NormalizedRealtimeEvent, { kind: "response_cancelled" }>,
    responseId: string,
    context: VoiceTurnContext,
    effects: VoiceTurnEffect[],
  ): VoiceTurnResult {
    if (this.discardOutput) {
      this.finishCancellation(responseId, context, effects);
      return { accepted: false, effects };
    }
    if (context.hasActiveNotice) {
      effects.push({
        kind: "finish-notice",
        completed: false,
        reason: "response_cancelled",
      });
    }
    if (context.purpose === "preview" && !this.discardOutput) {
      effects.push({
        kind: "fail-preview",
        stage: "provider.response_cancelled",
        message: event.reason || "Provider cancelled preview response",
        code: event.reason,
        responseId,
        turnId: event.turnId ?? this.turnId,
      });
      return { accepted: false, effects };
    }
    this.responseInProgress = false;
    this.serverResponseDone = false;
    if (responseId) this.toolCallResponseIds.delete(responseId);
    if (this.semantics.interrupt.playbackReceipts) {
      if (
        context.phase === "speaking" ||
        context.bufferedOutputBytes > 0 ||
        context.queuedPlaybackMs > 0
      ) {
        effects.push(
          {
            kind: "flush-stopped-playback",
            responseId: responseId || this.responseId,
            turnId: event.turnId || this.turnId,
          },
          { kind: "clear-playback" },
          { kind: "set-listening" },
        );
      }
      this.responseId = "";
      this.turnId = "";
      if (
        context.toolsRunning === 0 &&
        !context.dispatchingNotice &&
        this.activity !== "user_speaking"
      ) {
        this.activity = "waiting_user";
        effects.push({ kind: "resume-waiting" });
      }
    } else if (context.phase === "speaking") {
      this.outputStreamDone = true;
    }
    return { accepted: true, effects };
  }

  private handleResponseDone(
    event: Extract<NormalizedRealtimeEvent, { kind: "response_done" }>,
    responseId: string,
    context: VoiceTurnContext,
    effects: VoiceTurnEffect[],
  ): VoiceTurnResult {
    if (context.purpose === "preview") {
      if (this.previewCompleted) return { accepted: false, effects };
      this.responseInProgress = false;
      this.serverResponseDone = true;
      if (context.phase === "speaking") this.outputStreamDone = true;
      const completed = this.completePreviewIfReady(effects);
      return { accepted: !completed, effects };
    }
    const wasToolCallTurn = Boolean(
      responseId && this.toolCallResponseIds.delete(responseId),
    );
    this.responseInProgress = false;
    this.serverResponseDone = true;
    if (context.phase === "speaking") {
      // Guarantees the playback tick drains back to listening even if audio_done was omitted.
      this.outputStreamDone = true;
    } else {
      if (context.hasActiveNotice && !context.dispatchingNotice) {
        effects.push({ kind: "finish-notice", completed: true });
      }
      if (
        context.toolsRunning === 0 &&
        !context.dispatchingNotice &&
        this.activity !== "user_speaking" &&
        !wasToolCallTurn
      ) {
        // tool-call response 的 done 只是本段结束；continuation 仍会继续同一回合。
        this.activity = "waiting_user";
        effects.push({ kind: "resume-waiting" });
      }
    }
    return { accepted: true, effects };
  }

  private interruptPendingAutoResponse(
    responseId: string,
    context: VoiceTurnContext,
    effects: VoiceTurnEffect[],
  ): boolean {
    if (
      !this.pendingAutoResponseCancel ||
      context.dispatchingNotice ||
      context.hasActiveNotice
    ) {
      return false;
    }
    this.pendingAutoResponseCancel = false;
    this.responseInProgress = true;
    this.serverResponseDone = false;
    this.responseId = responseId;
    this.interrupt("manual", context, effects, false, true);
    return true;
  }

  private interrupt(
    trigger: "manual" | "server_vad",
    context: VoiceTurnContext,
    effects: VoiceTurnEffect[],
    responsePending: boolean,
    resumeWhenIdle: boolean,
  ): void {
    if (context.hasActiveNotice) {
      effects.push({
        kind: "finish-notice",
        completed: false,
        reason: trigger,
      });
    }
    if (this.discardOutput) return;

    const responseInProgress =
      this.responseInProgress || responsePending;
    if (
      context.phase !== "speaking" &&
      context.queuedPlaybackMs <= 0 &&
      context.bufferedOutputBytes === 0 &&
      !responseInProgress
    ) {
      effects.push({ kind: "clear-transcript" });
      return;
    }

    if (
      this.serverResponseDone &&
      this.semantics.interrupt.afterResponseDone === "drain-locally"
    ) {
      this.outputStreamDone = false;
      this.serverResponseDone = false;
      this.responseInProgress = false;
      this.responseId = "";
      effects.push(
        { kind: "clear-playback" },
        { kind: "set-listening" },
        { kind: "clear-transcript" },
      );
      if (resumeWhenIdle && this.activity !== "user_speaking") {
        this.activity = "waiting_user";
        effects.push({ kind: "resume-waiting", resetSilence: true });
      }
      return;
    }

    const shouldCancel =
      this.semantics.interrupt.cancel === "any-trigger" ||
      (this.semantics.interrupt.cancel === "manual-while-generating" &&
        trigger === "manual" &&
        responseInProgress);
    // 本地播放总是立即停止；是否向 provider 发送 cancel 由各协议语义决定。
    const cancelEventId =
      shouldCancel && this.semantics.interrupt.cancelEventId
        ? `cancel_${randomUUID()}`
        : undefined;
    const interruptedResponseId = this.responseId;
    const interruptedTurnId = this.turnId;
    const waitForResponseIds =
      responsePending &&
      this.semantics.interrupt.discard === "while-awaiting-run" &&
      !this.serverResponseDone &&
      (!this.responseId || !this.turnId);
    this.discardOutput =
      this.semantics.interrupt.discard === "always" ||
      (this.semantics.interrupt.discard === "when-cancel-sent" &&
        Boolean(cancelEventId)) ||
      waitForResponseIds;
    this.cancelTargetResponseId = this.discardOutput
      ? interruptedResponseId
      : "";
    this.cancelEventId = cancelEventId ?? "";
    this.markResponseCancelled(this.responseId);
    this.outputStreamDone = false;
    if (this.semantics.interrupt.settle === "audio-boundary") {
      this.responseInProgress = false;
      this.serverResponseDone = false;
      if (!this.discardOutput) {
        this.responseId = "";
        this.turnId = "";
      }
    }
    effects.push(
      {
        kind: "interrupt",
        trigger,
        responseId: interruptedResponseId,
        turnId: interruptedTurnId,
        responseInProgress,
        cancelEventId,
      },
      { kind: "clear-playback" },
      { kind: "set-listening" },
      { kind: "clear-transcript" },
    );
    if (this.discardOutput) {
      effects.push({
        kind: "start-cancel-deadline",
        waitForResponseIds,
      });
    }
  }

  private finishCancellation(
    responseId: string,
    context: VoiceTurnContext,
    effects: VoiceTurnEffect[],
  ): void {
    this.markResponseCancelled(responseId);
    effects.push({ kind: "clear-cancel-deadline" });
    if (this.cancelEventId) {
      this.settledCancelEventIds.add(this.cancelEventId);
      if (this.settledCancelEventIds.size > 128) {
        const oldest = this.settledCancelEventIds.values().next().value;
        if (oldest !== undefined) this.settledCancelEventIds.delete(oldest);
      }
    }
    this.cancelEventId = "";
    this.cancelTargetResponseId = "";
    this.discardOutput = false;
    this.responseInProgress = false;
    this.serverResponseDone = false;
    this.responseId = "";
    this.turnId = "";
    if (
      context.toolsRunning === 0 &&
      this.activity !== "user_speaking"
    ) {
      this.activity = "waiting_user";
      effects.push({ kind: "resume-waiting" });
    }
  }

  private markResponseCancelled(responseId: string): void {
    if (!responseId) return;
    this.cancelledResponses.add(responseId);
    this.toolCallResponseIds.delete(responseId);
    const oldest = this.cancelledResponses.values().next().value;
    if (this.cancelledResponses.size > 128 && oldest !== undefined) {
      this.cancelledResponses.delete(oldest);
    }
  }

  private cancellationAppliesTo(responseId: string): boolean {
    if (!this.discardOutput || !this.cancelTargetResponseId) return true;
    const effectiveResponseId = responseId || this.responseId;
    return (
      !effectiveResponseId ||
      effectiveResponseId === this.cancelTargetResponseId
    );
  }

  private isResponseOutputEvent(
    event: NormalizedRealtimeEvent,
  ): boolean {
    switch (event.kind) {
      case "response_started":
      case "audio_started":
      case "audio_delta":
      case "audio_done":
      case "audio_stop":
      case "text_delta":
      case "text_done":
      case "tool_calls":
        return true;
      default:
        return false;
    }
  }

  private completePreviewIfReady(effects: VoiceTurnEffect[]): boolean {
    if (this.previewCompleted) return false;
    if (!this.previewPlaybackDrained) return false;
    // provider 终止与本地播放排空可能任意先后到达，两个条件都满足后才完成预览。
    if (
      this.semantics.previewCompletion === "provider-terminal" &&
      !this.serverResponseDone
    ) {
      return false;
    }
    this.previewCompleted = true;
    this.responseInProgress = false;
    effects.push({ kind: "complete-session" });
    return true;
  }

  private enterSpeaking(responseId: string): void {
    this.outputStreamDone = false;
    this.audioStartedResponseId = responseId;
  }

  private resetResponse(): void {
    this.responseInProgress = false;
    this.serverResponseDone = false;
    this.responseId = "";
    this.turnId = "";
    this.outputStreamDone = false;
    this.audioStartedResponseId = "";
    this.audioDoneTurn = undefined;
    this.pendingAutoResponseCancel = false;
  }

  private isCancelNotActive(
    event: NormalizedRealtimeEvent,
  ): event is Extract<NormalizedRealtimeEvent, { kind: "error" }> {
    return (
      event.kind === "error" &&
      Boolean(event.clientEventId) &&
      (event.code === "response_cancel_not_active" ||
        event.message === "no active response")
    );
  }
}
