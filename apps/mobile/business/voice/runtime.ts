import { randomUUID } from "node:crypto";
import {
  VoiceCredentialStore,
  type VoiceConfigurationSnapshot,
} from "./credentials.js";
import { LiveVoiceSession } from "./live-session.js";
import { NoticeQueue } from "./notice-queue.js";
import { VoiceConversationWindow } from "./conversation-window.js";
import { VoiceHomeReferences } from "./tools/home.js";
import { describeVoiceFailure, nativeAudioFailure } from "./failure.js";
import type { VoiceConversationMessage, VoiceSessionFailure } from "@lulu/runtime/telemetry";
import {
  createVoiceProtocol,
  type RealtimeProtocolAdapter,
} from "./protocol.js";
import type {
  VoiceProactiveNotice,
  VoiceRuntimeOptions,
  VoiceState,
} from "./types.js";
import type { VoiceMicrophonePermission } from "../../shared/protocol/voice.js";
import { formatMessage } from "../../shared/i18n/messages.js";

const STANDBY_POLL_MS = 60;
const PERMISSION_POLL_MS = 250;

function normalizeMicrophonePermission(value: string): VoiceMicrophonePermission {
  switch (value) {
    case "granted":
    case "denied":
    case "undetermined":
    case "cancelled":
    case "unavailable":
      return value;
    default:
      return "unknown";
  }
}

/**
 * Foreground voice supervisor: coordinates microphone permission, local KWS
 * standby polling, at most one disposable LiveVoiceSession at a time, and
 * cross-session background task receipts / `WHEN_IDLE` notice delivery.
 */
export class VoiceRuntime {
  private readonly credentials: VoiceCredentialStore;
  private protocol: RealtimeProtocolAdapter;
  private state: VoiceState;
  private session?: LiveVoiceSession;
  private latestContextNote = "";
  private pluginContextNote = "";
  private readonly conversationWindow = new VoiceConversationWindow();
  private conversation?: { id: string; messages: VoiceConversationMessage[]; homeReferences: VoiceHomeReferences };
  // 没有可接收通知的会话时先排队；会话建立后按原顺序转入。
  private readonly pendingNotices = new NoticeQueue(16, 0, (notice, reason) =>
    this.settleNotice(notice, reason),
  );
  private standbyTimer?: ReturnType<typeof setTimeout>;
  private broadcastHoldTimer?: ReturnType<typeof setTimeout>;
  // 每次启动/停止 standby 都递增；旧异步启动完成时据此自行失效。
  private standbyGeneration = 0;
  private standbyPreparing?: number;
  // live start 等待麦克风授权时使用的代际；待机不得抢占这条等待。
  private livePermissionWaitGeneration?: number;
  private suppressAutoStandbyPrompt = false;
  private permissionRequestPending = false;
  private sessionOpenedForBroadcast = false;
  // 插件临时监听只对打开它的会话有效；旧监听结束时不能改动新会话状态。
  private pluginListening?: { session: LiveVoiceSession; deadlineMs: number };
  private prePreviewTranscript?: string;
  private closed = false;

  constructor(private readonly options: VoiceRuntimeOptions) {
    this.pluginContextNote = (options.initialPluginContext?.() ?? "").trim();
    this.credentials = new VoiceCredentialStore(options.vault);
    this.protocol =
      options.protocol ??
      this.buildProtocol(
        this.credentials.selectedProviderId || process.env.VOICE_PROVIDER,
      );
    this.state = {
      phase: this.credentials.corruptOnLoad ? "error" : "idle",
      muted: false,
      microphonePermission: normalizeMicrophonePermission(options.audio.status().permission),
      microphonePermissionPending: false,
      transcript: "",
      error: this.credentials.corruptOnLoad
        ? formatMessage("runtimeVoiceCredentialsUnavailableConfigureThemAgain")
        : "",
    };
  }

  configuration(): VoiceConfigurationSnapshot {
    return this.credentials.configuration(this.protocol.providerId);
  }

  /**
   * Providers normalize their own aliases (`moss-live` -> `moss`), so the stored
   * endpoint is looked up by the resolved id rather than the caller's raw string.
   */
  private buildProtocol(providerId?: string): RealtimeProtocolAdapter {
    const base = createVoiceProtocol({ providerId });
    const endpoint = this.credentials.endpointFor(base.providerId);
    return endpoint
      ? createVoiceProtocol({ providerId: base.providerId, baseUrl: endpoint })
      : base;
  }

  /** Explicit retry from the UI: request microphone access, then restore local standby when configured. */
  async retryWake(): Promise<void> {
    this.suppressAutoStandbyPrompt = false;
    if (!this.credentials.resolveApiKey(this.protocol.providerId)) {
      this.promptMicrophonePermission();
      return;
    }
    await this.enterStandby({ promptCancelled: true });
  }

  /** Re-reads the native permission for snapshots without disturbing standby polling. */
  refreshMicrophonePermission(): VoiceMicrophonePermission {
    const permission = this.readMicrophonePermission();
    this.publishPermission(permission);
    return permission;
  }

  /** Foreground/space reconciliation may only rebuild standby when no real failure would be hidden. */
  shouldAutoEnterStandby(): boolean {
    const { phase, microphonePermission, error } = this.state;
    if (phase === "idle") return true;
    if (phase === "permission") return microphonePermission === "granted";
    if (phase !== "error" || microphonePermission !== "granted") return false;
    return error === this.microphonePermissionError("cancelled") ||
      error === this.microphonePermissionError("denied") ||
      error === this.microphonePermissionError("unknown") ||
      error === this.microphonePermissionError("unavailable");
  }

  private readMicrophonePermission(): VoiceMicrophonePermission {
    if (this.closed) return this.state.microphonePermission;
    return normalizeMicrophonePermission(this.options.audio.status().permission);
  }

  selectProvider(providerId: string): VoiceConfigurationSnapshot {
    if (this.closed) throw new Error(formatMessage("runtimeVoiceClosed"));
    this.suppressAutoStandbyPrompt = false;
    this.protocol = this.buildProtocol(providerId);
    this.credentials.setProviderId(this.protocol.providerId);
    this.publish({ wakeNeedsConfiguration: false });
    // 旧 protocol 的连接仍可能继续发声；切换后统一停止再按条件重建。
    this.stop();
    this.refreshMicrophonePermission();
    if (this.credentials.resolveApiKey(this.protocol.providerId)) {
      void this.enterStandby();
    }
    return this.configuration();
  }

  refreshCredentials(autoStandby = true, modelProviderId?: string): VoiceConfigurationSnapshot {
    if (this.state.wakeNeedsConfiguration && modelProviderId === this.protocol.providerId &&
        this.credentials.usesModelApiKey(modelProviderId)) {
      this.publish({ wakeNeedsConfiguration: false });
      this.stop();
    }
    const configuration = this.configuration();
    this.refreshMicrophonePermission();
    if (!configuration.hasKey && !["idle", "error"].includes(this.state.phase)) {
      this.stop();
    } else if (
      autoStandby &&
      configuration.hasKey &&
      ["idle", "error"].includes(this.state.phase)
    ) {
      void this.enterStandby();
    }
    return configuration;
  }

  configure(value: string): void {
    if (this.closed) throw new Error(formatMessage("runtimeVoiceClosed"));
    this.suppressAutoStandbyPrompt = false;
    const next = this.credentials.setApiKey(this.protocol.providerId, value);
    this.publish({ wakeNeedsConfiguration: false });
    // 现有连接仍持有旧 key；先断开，再按当前权限和服务商配置重新 standby。
    this.stop();
    this.refreshMicrophonePermission();
    this.options.tracer?.registerSecret(next);
    if (this.credentials.resolveApiKey(this.protocol.providerId)) void this.enterStandby();
  }

  clearCredentials(): void {
    if (this.closed) throw new Error(formatMessage("runtimeVoiceClosed"));
    this.suppressAutoStandbyPrompt = false;
    this.credentials.clearApiKey(this.protocol.providerId);
    this.publish({ wakeNeedsConfiguration: false });
    this.stop();
    this.refreshMicrophonePermission();
  }

  configureVoiceId(value: string): void {
    if (this.closed) throw new Error(formatMessage("runtimeVoiceClosed"));
    this.credentials.setVoiceId(this.protocol.providerId, value);
    this.refreshMicrophonePermission();
    if (this.state.wakeNeedsConfiguration) {
      this.publish({ wakeNeedsConfiguration: false });
      void this.enterStandby();
    }
  }

  configureEndpoint(value: string): void {
    if (this.closed) throw new Error(formatMessage("runtimeVoiceClosed"));
    this.credentials.setEndpoint(this.protocol.providerId, value);
    // 端点变化只影响下一次握手；现有连接保持原地址，和切换密钥的处理一致。
    this.suppressAutoStandbyPrompt = false;
    this.publish({ wakeNeedsConfiguration: false });
    this.protocol = this.buildProtocol(this.protocol.providerId);
    this.stop();
    this.refreshMicrophonePermission();
    if (this.credentials.resolveApiKey(this.protocol.providerId)) {
      void this.enterStandby();
    }
  }

  snapshot(): VoiceState {
    return { ...this.state };
  }

  /**
   * Queues a proactive notice (`WHEN_IDLE`) if a live conversation is active;
   * always persists `notice.contextNote` so subsequent sessions retain the receipt.
   */
  enqueueNotice(notice: VoiceProactiveNotice): void {
    if (this.closed) {
      this.settleNotice(notice, "runtime_closed");
      return;
    }
    if (notice.contextNote) {
      this.latestContextNote = notice.contextNote.trim();
    }
    if (this.session?.sessionPurpose === "conversation") {
      this.session.enqueueNotice(notice);
    } else {
      this.pendingNotices.enqueue(notice);
    }
  }

  /** Updates background context note for future turns or active session instructions. */
  setContextNote(note: string, syncActiveSession = false): void {
    if (this.closed) return;
    this.latestContextNote = note.trim();
    this.session?.updateContextNote(this.latestContextNote, syncActiveSession);
  }

  /** Updates ambient plugin persona and context slices independently from task receipts. */
  setPluginContext(note: string, syncActiveSession = true): void {
    if (this.closed) return;
    this.pluginContextNote = note.trim();
    if (this.session?.sessionPurpose === "conversation") {
      this.session.updatePluginContext(this.pluginContextNote, syncActiveSession);
    }
  }

  /** Refreshes plugin-contributed voice tools on an active conversation session. */
  refreshPluginVoiceTools(): void {
    if (this.closed) return;
    if (this.session?.sessionPurpose === "conversation") {
      this.session.updatePluginVoiceTools(this.options.pluginVoiceTools?.() ?? [], true);
    }
  }

  /** Temporarily enables capture on a session opened for plugin broadcasts. */
  async listenUntil(deadlineMs: number, signal: AbortSignal): Promise<void> {
    if (
      this.closed ||
      signal.aborted ||
      this.options.audio.status().permission !== "granted" ||
      !this.credentials.resolveApiKey(this.protocol.providerId) ||
      this.session?.sessionPurpose === "preview"
    ) {
      return;
    }

    // Keep an existing user session and its microphone setting.
    const current = this.session;
    if (current && !current.isDisposed && !this.sessionOpenedForBroadcast) {
      if (!current.isMuted) current.holdIdleFor(deadlineMs - Date.now());
      return;
    }
    const opening = !current || current.isDisposed ? this.start({ initialMuted: true }) : undefined;
    const active = this.session;
    if (active && this.sessionOpenedForBroadcast) {
      this.clearBroadcastHoldTimer();
      // 本次监听独占该临时会话的麦克风；abort 时只撤销仍属于它的监听权。
      const listening = { session: active, deadlineMs };
      this.pluginListening = listening;
      active.mute(false);
      active.holdIdleFor(deadlineMs - Date.now());
      signal.addEventListener("abort", () => {
        if (this.pluginListening !== listening) return;
        this.pluginListening = undefined;
        if (this.session === active && !active.isDisposed && this.sessionOpenedForBroadcast) {
          active.mute(true);
          this.scheduleBroadcastStandby(active, 20_000);
        }
      }, { once: true });
    }
    await opening;
  }

  /**
   * Speaks proactive plugin text with playback-completion synchronization.
   * Resolves `{ completed: true }` only when hardware audio playback drains,
   * or `{ completed: false, interruptedReason }` if interrupted, closed, or inactive.
   */
  async speak(options: {
    spokenText: string;
    contextNote?: string;
    delivery?: "when_idle" | "interrupt";
    capturePolicy?: "inherit" | "duplex" | "muted_broadcast";
    verbatim?: boolean;
    respectQuietHours?: boolean;
    holdAliveMs?: number;
    closeToStandbyOnComplete?: boolean;
    signal?: AbortSignal;
  }): Promise<{ readonly completed: boolean; readonly interruptedReason?: string }> {
    const text = options.spokenText.trim();
    const signal = options.signal;
    const cancelled = { completed: false, interruptedReason: "speech_cancelled" } as const;
    if (signal?.aborted) return cancelled;
    if (this.closed) {
      return { completed: false, interruptedReason: "voice_closed" };
    }
    if (!text) {
      return { completed: false, interruptedReason: "empty_speech" };
    }
    if (options.contextNote) {
      this.setContextNote(options.contextNote, true);
    }
    if (options.respectQuietHours && this.options.isQuietHoursNow?.()) {
      if (this.state.phase !== "speaking") {
        this.options.audio.clearPlayback();
      }
      return { completed: false, interruptedReason: "quiet_hours_suppressed" };
    }
    this.clearBroadcastHoldTimer();

    const mutedBroadcast = options.capturePolicy === "muted_broadcast";
    if (!this.session || this.session.sessionPurpose !== "conversation" || this.session.isDisposed) {
      if (!this.credentials.resolveApiKey(this.protocol.providerId)) {
        return { completed: false, interruptedReason: "voice_provider_unconfigured" };
      }
      if (this.options.audio.status().permission !== "granted") {
        return { completed: false, interruptedReason: "microphone_permission_required" };
      }
      if (this.session?.sessionPurpose === "preview") {
        this.stop();
      }
      if (["idle", "standby", "error", "permission"].includes(this.state.phase)) {
        try {
          await this.start({ initialMuted: mutedBroadcast });
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          return {
            completed: false,
            interruptedReason: detail ? `session_start_failed:${detail}` : "session_start_failed",
          };
        }
      }
    }

    const active = this.session;
    if (signal?.aborted) return cancelled;
    if (!active || active.sessionPurpose !== "conversation" || active.isDisposed) {
      const reason =
        this.state.error ||
        (this.state.phase === "permission"
          ? "microphone_permission_required"
          : "session_inactive");
      return { completed: false, interruptedReason: reason };
    }
    if (options.respectQuietHours && this.options.isQuietHoursNow?.()) {
      if (this.state.phase !== "speaking") {
        this.options.audio.clearPlayback();
      }
      if (mutedBroadcast && this.sessionOpenedForBroadcast) {
        this.scheduleBroadcastStandby(active, 600);
      }
      return { completed: false, interruptedReason: "quiet_hours_suppressed" };
    }

    // 广播可能临时静音或重新打开麦克风；通知结算时必须恢复调用前的采集策略。
    const previousMuted = active.isMuted;
    const listeningDuringBroadcast = this.pluginListening?.session === active;
    if (mutedBroadcast && !previousMuted) {
      active.mute(true);
    } else if (options.capturePolicy === "duplex" && previousMuted) {
      this.sessionOpenedForBroadcast = false;
      active.mute(false);
    }

    return new Promise((resolve) => {
      const cancel = () => active.cancelNotice(notice);
      const notice: VoiceProactiveNotice = {
        id: `plugin_speak_${randomUUID()}`,
        spokenText: text,
        contextNote: options.contextNote,
        delivery: options.delivery ?? "when_idle",
        verbatim: options.verbatim,
        respectQuietHours: options.respectQuietHours,
        onResult: (result) => {
          signal?.removeEventListener("abort", cancel);
          if (mutedBroadcast && this.session === active && !active.isDisposed) {
            const listening = this.pluginListening;
            if (listeningDuringBroadcast || listening?.session === active) {
              if (listening?.session === active) {
                active.mute(false);
                active.holdIdleFor(listening.deadlineMs - Date.now());
              }
            } else if (options.closeToStandbyOnComplete) {
              this.scheduleBroadcastStandby(active, 600);
            } else if (this.sessionOpenedForBroadcast) {
              this.scheduleBroadcastStandby(active, Math.max(1_000, options.holdAliveMs ?? 15_000));
            } else if (!previousMuted) {
              active.mute(false);
            }
          }
          resolve(result);
        },
      };
      if (signal?.aborted) {
        notice.onResult?.(cancelled);
      } else {
        signal?.addEventListener("abort", cancel, { once: true });
        active.enqueueNotice(notice);
      }
    });
  }

  async enterStandby(options: { promptCancelled?: boolean } = {}): Promise<void> {
    if (
      this.closed ||
      this.options.canAutoStandby?.() === false ||
      this.state.wakeNeedsConfiguration ||
      !this.credentials.resolveApiKey(this.protocol.providerId)
    ) {
      return;
    }
    if (
      this.livePermissionWaitGeneration !== undefined &&
      this.isStandbyGeneration(this.livePermissionWaitGeneration)
    ) {
      return;
    }
    if (this.state.phase === "standby" || this.standbyPreparing !== undefined) return;

    const initial = this.options.audio.status();
    if (initial.errorCode === "AUDIOFOCUS_LOSS") {
      this.publishPermission(normalizeMicrophonePermission(initial.permission));
      this.failWake("wake.focus", nativeAudioFailure(initial));
      return;
    }
    const permission = normalizeMicrophonePermission(initial.permission);
    this.publishPermission(permission);
    if (permission !== "granted") {
      if (this.suppressAutoStandbyPrompt) {
        return;
      }
      let result: VoiceMicrophonePermission = permission;
      try {
        // 首次授权（undetermined）可由自动待机发起并防止重复弹窗；用户取消过（cancelled）只能在显式重试时再次弹窗。
        const shouldRequestPermission =
          (permission === "undetermined" && this.state.phase !== "permission") ||
          (permission === "cancelled" && options.promptCancelled === true);
        if (shouldRequestPermission) {
          result = this.requestMicrophonePermission();
          if (result === "granted") this.publishPermission(result);
        }
      } catch (error) {
        this.permissionRequestPending = false;
        this.failWake("audio.permission", error, false, {
          microphonePermission: normalizeMicrophonePermission(this.options.audio.status().permission),
          microphonePermissionPending: false,
        });
        return;
      }
      if (result !== "granted") {
        if (result !== "undetermined") {
          this.clearStandbyTimer();
          this.options.audio.stop();
          this.permissionRequestPending = false;
          this.publish({
            phase: "error",
            microphonePermission: result,
            microphonePermissionPending: false,
            error: this.microphonePermissionError(result),
          });
          return;
        }
        this.publish({
          phase: "permission",
          microphonePermission: result,
          microphonePermissionPending: this.permissionRequestPending,
          error: formatMessage("runtimeAllowMicrophoneAccess"),
        });
        const generation = ++this.standbyGeneration;
        this.clearStandbyTimer();
        this.standbyTimer = setTimeout(() => {
          if (this.isStandbyGeneration(generation)) {
            void this.enterStandby();
          }
        }, PERMISSION_POLL_MS);
        return;
      }
    }

    if (initial.wakeFocus === "waiting") {
      this.waitForAudioFocus();
      return;
    }

    const generation = ++this.standbyGeneration;
    this.standbyPreparing = generation;
    try {
      const resumeFocus = initial.wakeFocus === "ready";
      const started = await this.options.audio.startWake(this.options.audio.beginWake(), resumeFocus);
      // 原生启动可能较慢；返回时若已被 stop/start 取代，不能再发布 standby。
      if (!this.isStandbyGeneration(generation)) return;
      const status = this.options.audio.status();
      if (!started) {
        if (status.wakeFocus) this.waitForAudioFocus();
        else if (resumeFocus) this.failWake("wake.focus", nativeAudioFailure(status));
        return;
      }
      if (status.wakeFocus) {
        this.failWake("wake.capture", nativeAudioFailure(status), true);
        this.waitForAudioFocus();
        return;
      }
      if (status.state !== "running" || status.captureMode !== "kws" || !status.kwsReady) {
        throw nativeAudioFailure(status);
      }
      this.clearStandbyTimer();
      this.standbyPreparing = undefined;
      this.publish({
        phase: "standby",
        muted: false,
        purpose: undefined,
        activeVoiceId: undefined,
        error: "",
      });
      this.pollStandby(generation);
    } catch (error) {
      if (!this.isStandbyGeneration(generation)) return;
      const status = this.options.audio.status();
      const detail = error instanceof Error ? error.message : String(error);
      const cause = status.errorCode && status.error && detail.includes(status.error)
        ? nativeAudioFailure(status)
        : error;
      this.failWake("wake.start", cause);
    } finally {
      if (this.standbyPreparing === generation) this.standbyPreparing = undefined;
    }
  }

  async start(options: { fromWakeWord?: boolean; initialMuted?: boolean } = {}): Promise<void> {
    if (this.closed) throw new Error(formatMessage("runtimeVoiceClosed"));
    this.clearBroadcastHoldTimer();
    this.suppressAutoStandbyPrompt = false;
    this.prePreviewTranscript = undefined;
    const broadcastHold = options.initialMuted === true;
    if (!broadcastHold) {
      this.sessionOpenedForBroadcast = false;
      this.pluginListening = undefined;
      if (
        this.session &&
        this.session.sessionPurpose === "conversation" &&
        !this.session.isDisposed &&
        this.session.isMuted
      ) {
        this.session.mute(false);
      }
    }
    if (!["idle", "standby", "error", "permission"].includes(this.state.phase)) {
      return;
    }
    const apiKey = this.credentials.resolveApiKey(this.protocol.providerId);
    if (!apiKey) throw new Error(formatMessage("configureVoiceKey"));

    const selectedVoiceId = this.credentials.voiceIdFor(this.protocol.providerId);
    const initialLanguage = this.options.defaultLanguage?.() ?? "zh-CN";
    const fromStandby = this.state.phase === "standby";

    ++this.standbyGeneration;
    this.clearStandbyTimer();
    if (!fromStandby) this.stop();
    this.sessionOpenedForBroadcast = broadcastHold;

    const generation = this.standbyGeneration;
    let permission = normalizeMicrophonePermission(this.options.audio.status().permission);
    if (permission !== "granted") {
      this.sessionOpenedForBroadcast = false;
      let result: VoiceMicrophonePermission = permission;
      try {
        result = this.requestMicrophonePermission();
      } catch (error) {
        this.permissionRequestPending = false;
        this.failWake("audio.permission", error, false, {
          microphonePermission: normalizeMicrophonePermission(this.options.audio.status().permission),
          microphonePermissionPending: false,
        });
        return;
      }
      if (result !== "granted") {
        this.options.audio.stop();
        if (result === "undetermined") {
          this.livePermissionWaitGeneration = generation;
          this.publish({
            phase: "permission",
            microphonePermission: result,
            microphonePermissionPending: this.permissionRequestPending,
            error: formatMessage("runtimeAllowMicrophoneAccessThenRetry"),
          });
          this.scheduleLivePermissionPoll(generation, () => {
            void this.start({ fromWakeWord: options.fromWakeWord, initialMuted: options.initialMuted });
          });
          return;
        }
        this.livePermissionWaitGeneration = undefined;
        this.permissionRequestPending = false;
        this.publish({
          phase: "error",
          microphonePermission: result,
          microphonePermissionPending: false,
          error: this.microphonePermissionError(result),
        });
        return;
      }
      permission = result;
    }
    this.livePermissionWaitGeneration = undefined;
    this.publishPermission(permission);

    const conversationId = this.options.conversationId?.() ?? this.conversationWindow.current();
    if (this.conversation?.id !== conversationId) {
      if (this.conversation) this.latestContextNote = "";
      this.options.conversationStore?.retainOnly?.(conversationId);
      this.conversation = {
        id: conversationId,
        messages: this.options.conversationStore?.load(conversationId) ?? [],
        homeReferences: new VoiceHomeReferences(),
      };
    }
    const history = [...this.conversation.messages];
    const home = this.options.home?.();
    const schedule = this.options.schedule?.();
    const session = new LiveVoiceSession({
      apiKey,
      voiceId: selectedVoiceId,
      purpose: "conversation",
      initialLanguage,
      initialContextNote: this.latestContextNote,
      initialPluginContext: this.options.initialPluginContext
        ? this.options.initialPluginContext()
        : this.pluginContextNote,
      pluginVoiceTools: this.options.pluginVoiceTools?.(),
      evaluateVoiceToolCall: this.options.evaluateVoiceToolCall,
      evaluateVoiceUserTurn: this.options.evaluateVoiceUserTurn,
      assembleVoiceTurn: this.options.assembleVoiceTurn,
      sessionId: conversationId,
      history,
      onConversation: (messages) => {
        if (this.conversation?.id !== conversationId) return;
        const retained = [...history, ...messages].slice(-80);
        let chars = retained.reduce((total, message) => total + message.content.length, 0);
        while (chars > 24_000 && retained.length > 1) chars -= retained.shift()!.content.length;
        this.conversation.messages = retained;
        this.options.conversationStore?.save(conversationId, retained);
      },
      fromWakeWord: options.fromWakeWord === true,
      initialMuted: broadcastHold,
      protocol: this.protocol,
      audio: this.options.audio,
      connect: this.options.connect,
      tracer: this.options.tracer,
      requestTask: this.options.requestTask,
      taskBridge: this.options.taskBridge,
      home: home ? { runtime: home, references: this.conversation.homeReferences } : undefined,
      expression: this.options.expression,
      schedule,
      isQuietHoursNow: this.options.isQuietHoursNow,
      onUserSpeechStarted: () => this.options.expression?.clearAutonomous(),
      onConversationActivity: () => {
        this.conversationWindow.touch();
        this.options.onConversationActivity?.();
      },
      redactSecrets: this.options.redactSecrets,
      onStatePatch: (patch) => {
        if (this.session === session) {
          this.publish(patch.phase === "listening" ? { ...patch, wakeNeedsConfiguration: false } : patch);
        }
      },
      onAudioLevel: this.options.onAudioLevel,
      onSessionComplete: () => {
        if (this.session === session) this.endSession();
      },
      onSessionError: (message, failure) => {
        if (this.session === session) this.fail(message, failure);
      },
    });
    this.session = session;
    await session.open();
    if (this.session === session && !session.isDisposed) {
      // 连接成功后再结算跨会话排队的通知，避免失败握手提前消费插件回执。
      for (const notice of this.pendingNotices.takeAll()) {
        if (notice.contextNote) {
          this.latestContextNote = notice.contextNote.trim();
          session.updateContextNote(this.latestContextNote, true);
        }
        if (notice.respectQuietHours && this.options.isQuietHoursNow?.()) {
          if (this.state.phase !== "speaking") {
            this.options.audio.clearPlayback();
          }
          this.settleNotice(notice, "quiet_hours_suppressed");
          continue;
        }
        session.enqueueNotice(notice);
      }
    }
  }

  async preview(options: { voiceId?: string; sampleText?: string } = {}): Promise<void> {
    if (this.closed) throw new Error(formatMessage("runtimeVoiceClosed"));
    const apiKey = this.credentials.resolveApiKey(this.protocol.providerId);
    if (!apiKey) throw new Error(formatMessage("configureVoiceKey"));

    let targetVoiceId = this.credentials.voiceIdFor(this.protocol.providerId);
    if (options.voiceId !== undefined) {
      const candidate = options.voiceId.trim();
      if (candidate && !/^[A-Za-z0-9_-]{1,256}$/.test(candidate)) {
        throw new Error(formatMessage("runtimeEnterAValidDoubaoSpeakerId"));
      }
      targetVoiceId =
        candidate || this.credentials.voiceIdFor(this.protocol.providerId);
    }

    this.suppressAutoStandbyPrompt = true;
    // 预览会覆写 UI transcript；开始前保存用户上一轮可见文本，结束后恢复。
    const savedTranscript =
      this.prePreviewTranscript !== undefined
        ? this.prePreviewTranscript
        : this.state.transcript;
    const initialLanguage = this.options.defaultLanguage?.() ?? "zh-CN";
    ++this.standbyGeneration;
    this.clearStandbyTimer();
    this.stop(undefined, "", true);
    this.prePreviewTranscript = savedTranscript;

    const session = new LiveVoiceSession({
      apiKey,
      voiceId: targetVoiceId,
      purpose: "preview",
      previewInput: this.options.previewInput,
      previewText: options.sampleText,
      initialLanguage,
      fromWakeWord: false,
      protocol: this.protocol,
      audio: this.options.audio,
      connect: this.options.connect,
      tracer: this.options.tracer,
      onStatePatch: (patch) => {
        if (this.session === session) this.publish(patch);
      },
      onAudioLevel: this.options.onAudioLevel,
      onSessionComplete: () => {
        if (this.session === session) this.endSession();
      },
      onSessionError: (message, failure) => {
        if (this.session === session) this.fail(message, failure);
      },
    });
    this.session = session;
    await session.open();
  }

  mute(value: boolean): void {
    if (this.sessionOpenedForBroadcast) {
      this.clearBroadcastHoldTimer();
      this.sessionOpenedForBroadcast = false;
      this.pluginListening = undefined;
    }
    this.session?.mute(value);
  }

  interrupt(trigger: "manual" | "server_vad" = "manual"): void {
    this.session?.interrupt(trigger);
  }

  endSession(preserveError = ""): void {
    ++this.standbyGeneration;
    this.livePermissionWaitGeneration = undefined;
    this.options.expression?.clear();
    this.clearStandbyTimer();
    this.clearBroadcastHoldTimer();
    this.sessionOpenedForBroadcast = false;
    this.pluginListening = undefined;
    const active = this.session;
    const wasPreview = active?.sessionPurpose === "preview";
    const restoredTranscript =
      wasPreview && this.prePreviewTranscript !== undefined
        ? this.prePreviewTranscript
        : undefined;
    this.prePreviewTranscript = undefined;
    this.session = undefined;
    if (active) {
      // 带 onResult 的通知属于等待中的调用方；无回调的平台通知才跨会话保留。
      for (const pending of active.takePendingNotices()) {
        if (pending.onResult) {
          this.settleNotice(pending, "session_ended");
        } else {
          this.pendingNotices.enqueue(pending);
        }
      }
      active.dispose(preserveError ? "immediate" : "graceful");
    } else {
      this.options.audio.clearPlayback();
      this.options.onAudioLevel?.(0);
    }
    if (wasPreview) {
      if (!this.options.audio.status().wakeFocus) this.options.audio.stop();
      this.options.onAudioLevel?.(0);
    }
    this.options.cancelTask?.();
    const permission = this.readMicrophonePermission();
    const canResumeWake =
      !this.closed &&
      this.options.canAutoStandby?.() !== false &&
      (!wasPreview || permission === "granted");
    if (preserveError && canResumeWake && this.options.audio.status().wakeFocus === "waiting") {
      // 临时失去音频焦点时先保留错误并等待焦点恢复；恢复后由待机重建清除错误。
      this.publish({
        phase: "error",
        microphonePermission: permission,
        muted: false,
        purpose: undefined,
        activeVoiceId: undefined,
        transcript: restoredTranscript ?? "",
        userTranscript: "",
        error: preserveError,
      });
      this.waitForAudioFocus();
      return;
    }
    if (!preserveError && canResumeWake) {
      this.publish({
        phase: "idle",
        microphonePermission: permission,
        muted: false,
        purpose: undefined,
        activeVoiceId: undefined,
        // 待机不展示上一轮对话；只有试听结束需要恢复试听前的助手字幕。
        transcript: restoredTranscript ?? "",
        userTranscript: "",
      });
      void this.enterStandby();
    } else {
      // 带错误结束时保持错误态等待显式重试，不能让自动待机成功把失败原因清空。
      this.stop(restoredTranscript, preserveError);
    }
  }

  /** Cancel pending or active local wake without ending a live conversation. */
  stopStandby(): void {
    if (this.standbyPreparing !== undefined || this.standbyTimer !== undefined ||
        ["standby", "permission"].includes(this.state.phase)) {
      this.stop();
    }
  }

  stop(restoredTranscriptOverride?: string, error = "", preparingPreview = false): void {
    ++this.standbyGeneration;
    this.livePermissionWaitGeneration = undefined;
    this.options.expression?.clear();
    this.standbyPreparing = undefined;
    this.clearStandbyTimer();
    this.clearBroadcastHoldTimer();
    this.sessionOpenedForBroadcast = false;
    this.pluginListening = undefined;
    const active = this.session;
    const restoredTranscript =
      restoredTranscriptOverride !== undefined
        ? restoredTranscriptOverride
        : active?.sessionPurpose === "preview" && this.prePreviewTranscript !== undefined
          ? this.prePreviewTranscript
          : undefined;
    this.prePreviewTranscript = undefined;
    this.session = undefined;
    if (active) {
      for (const pending of active.takePendingNotices()) {
        if (pending.onResult) {
          this.settleNotice(pending, "session_stopped");
        } else {
          this.pendingNotices.enqueue(pending);
        }
      }
      active.dispose("immediate");
    }
    this.options.audio.stop();
    this.options.onAudioLevel?.(0);
    this.options.cancelTask?.();
    this.permissionRequestPending = false;
    this.publish({
      phase: error ? "error" : preparingPreview ? "connecting" : "idle",
      microphonePermission: this.readMicrophonePermission(),
      microphonePermissionPending: false,
      muted: false,
      purpose: preparingPreview ? "preview" : undefined,
      activeVoiceId: undefined,
      transcript: restoredTranscript ?? "",
      userTranscript: "",
      error: error || (this.state.wakeNeedsConfiguration && !preparingPreview ? this.state.error : ""),
    });
  }

  close(): void {
    this.closed = true;
    this.stop();
    this.pendingNotices.clear("runtime_closed");
  }

  private settleNotice(notice: VoiceProactiveNotice, reason: string): void {
    try {
      notice.onResult?.({ completed: false, interruptedReason: reason });
    } catch {
      // Isolate notice settlement listener errors from VoiceRuntime teardown.
    }
  }

  private pollStandby(generation: number): void {
    if (!this.isStandbyGeneration(generation) || this.state.phase !== "standby") {
      return;
    }
    const status = this.options.audio.status();
    this.publishPermission(normalizeMicrophonePermission(status.permission));
    if (status.state !== "running" || status.captureMode !== "kws" || !status.kwsReady) {
      if (status.errorCode === "ACTIVITY_PAUSED") {
        this.stop();
        return;
      }
      this.failWake("wake.capture", nativeAudioFailure(status), Boolean(status.wakeFocus));
      if (status.wakeFocus) void this.enterStandby();
      return;
    }
    if (status.wakeWord) {
      void this.start({ fromWakeWord: true });
      return;
    }
    // 原生音频桥没有 KWS 事件流，以 60ms 轮询状态；每轮都校验会话代际。
    this.standbyTimer = setTimeout(() => this.pollStandby(generation), STANDBY_POLL_MS);
  }

  private promptMicrophonePermission(): void {
    if (this.closed || this.options.canAutoStandby?.() === false || this.state.wakeNeedsConfiguration ||
        this.permissionRequestPending) return;
    const current = normalizeMicrophonePermission(this.options.audio.status().permission);
    this.publishPermission(current);
    if (current !== "undetermined" && current !== "cancelled") return;
    let result: VoiceMicrophonePermission;
    try {
      result = this.requestMicrophonePermission();
      this.publishPermission(result);
    } catch (error) {
      this.permissionRequestPending = false;
      this.failWake("audio.permission", error, false, {
        microphonePermission: normalizeMicrophonePermission(this.options.audio.status().permission),
        microphonePermissionPending: false,
      });
      return;
    }
    if (result !== "undetermined") return;
    const generation = ++this.standbyGeneration;
    this.clearStandbyTimer();
    this.pollPermissionOnly(generation);
  }

  private scheduleLivePermissionPoll(generation: number, retry: () => void): void {
    this.standbyTimer = setTimeout(() => {
      if (!this.isStandbyGeneration(generation)) return;
      const permission = normalizeMicrophonePermission(this.options.audio.status().permission);
      if (permission === "granted") {
        this.standbyTimer = undefined;
        this.livePermissionWaitGeneration = undefined;
        retry();
        return;
      }
      if (permission === "undetermined") {
        this.publishPermission(permission);
        this.scheduleLivePermissionPoll(generation, retry);
        return;
      }
      this.standbyTimer = undefined;
      this.livePermissionWaitGeneration = undefined;
      this.permissionRequestPending = false;
      this.options.audio.stop();
      this.publish({
        phase: "error",
        microphonePermission: permission,
        microphonePermissionPending: false,
        error: this.microphonePermissionError(permission),
      });
    }, PERMISSION_POLL_MS);
  }

  private pollPermissionOnly(generation: number): void {
    if (!this.isStandbyGeneration(generation)) return;
    const permission = normalizeMicrophonePermission(this.options.audio.status().permission);
    this.publishPermission(permission);
    // 只有系统弹窗尚未给出结果（undetermined）时才值得继续轮询；cancelled 等终态必须停下，
    // 否则无 Key 的授权入口会在用户取消后一直每 250ms 查询原生权限。
    if (permission === "undetermined") {
      this.standbyTimer = setTimeout(() => {
        if (this.isStandbyGeneration(generation)) this.pollPermissionOnly(generation);
      }, PERMISSION_POLL_MS);
      return;
    }
    this.standbyTimer = undefined;
  }

  private waitForAudioFocus(): void {
    const generation = ++this.standbyGeneration;
    this.clearStandbyTimer();
    this.standbyTimer = setTimeout(() => {
      if (!this.isStandbyGeneration(generation) ||
          this.options.canAutoStandby?.() === false) return;
      const status = this.options.audio.status();
      this.publishPermission(normalizeMicrophonePermission(status.permission));
      if (status.wakeFocus) void this.enterStandby();
      else if (status.errorCode === "ACTIVITY_PAUSED") this.stop();
      else this.failWake("wake.focus", nativeAudioFailure(status));
    }, PERMISSION_POLL_MS);
  }

  private failWake(stage: string, error: unknown, recovering = false, patch: Partial<VoiceState> = {}): void {
    const secret = this.credentials.resolveApiKey(this.protocol.providerId);
    // 保留原生 stage/code 进入 telemetry 与 UI，避免把不同底层失败折叠成通用错误。
    const failure = describeVoiceFailure(stage, error, secret);
    this.options.tracer?.start("voice.wake", "span", { traceId: "", traceName: "voice.wake" }).end({
      "langfuse.observation.level": "ERROR",
      "langfuse.observation.status_message": failure.message,
      "langfuse.observation.metadata.failureStage": failure.stage,
      ...(failure.code ? { "langfuse.observation.metadata.errorCode": failure.code } : {}),
    });
    const message = formatMessage("runtimeWakeStageFailed", { stage, detail: failure.message });
    if (!recovering) this.options.audio.stop();
    this.publish({ ...patch, phase: "error", muted: false, error: message });
  }

  private fail(message: string, failure?: VoiceSessionFailure): void {
    const status = this.options.audio.status();
    const permission = normalizeMicrophonePermission(status.permission);
    const code = failure?.code;
    const audioCode = status.errorCode || (failure?.stage.startsWith("audio.") ? code : undefined);
    if (audioCode === "ACTIVITY_PAUSED") {
      this.stop();
      return;
    }
    const configurationRejected = code === "invalid_api_key" || code === "authentication_error" ||
      code === "401" || code === "403" || code === "HTTP_401" || code === "HTTP_403" ||
      (!code && failure?.stage === "provider.error" && this.state.phase === "connecting");
    if (configurationRejected) {
      // 鉴权失败要让唤醒入口提示重新配置，不能静默退回 idle standby。
      this.publish({ wakeNeedsConfiguration: true });
    }
    if (audioCode === "AUDIOFOCUS_LOSS" || configurationRejected ||
        (permission !== "granted" && !status.wakeFocus)) {
      this.stop(undefined, message);
      return;
    }
    this.endSession(message);
  }

  private isStandbyGeneration(generation: number): boolean {
    return !this.closed && generation === this.standbyGeneration;
  }

  private scheduleBroadcastStandby(active: LiveVoiceSession, delayMs: number): void {
    this.clearBroadcastHoldTimer();
    // 先延长会话 idle 宽限，再在延迟结束后关闭临时广播会话。
    active.holdIdleFor(delayMs + 500);
    const timer = setTimeout(() => {
      if (this.broadcastHoldTimer === timer) {
        this.broadcastHoldTimer = undefined;
      }
      if (!this.closed && this.session === active && !active.isDisposed) {
        this.sessionOpenedForBroadcast = false;
        this.endSession();
      }
    }, delayMs);
    (timer as ReturnType<typeof setTimeout> & { unref?: () => void }).unref?.();
    this.broadcastHoldTimer = timer;
  }

  private clearBroadcastHoldTimer(): void {
    if (this.broadcastHoldTimer) clearTimeout(this.broadcastHoldTimer);
    this.broadcastHoldTimer = undefined;
  }

  private clearStandbyTimer(): void {
    if (this.standbyTimer) clearTimeout(this.standbyTimer);
    this.standbyTimer = undefined;
  }

  private microphonePermissionError(permission: VoiceMicrophonePermission): string {
    switch (permission) {
      case "cancelled":
        return formatMessage("runtimeMicrophoneRequestCancelled");
      case "denied":
        return formatMessage("runtimeMicrophonePermissionDenied");
      case "unknown":
        return formatMessage("runtimeMicrophonePermissionUnknown");
      default:
        return formatMessage("runtimeMicrophoneAccessUnavailable");
    }
  }

  private requestMicrophonePermission(): VoiceMicrophonePermission {
    if (this.permissionRequestPending) return "undetermined";
    this.setPermissionRequestPending(true);
    return normalizeMicrophonePermission(this.options.audio.requestPermission());
  }

  private setPermissionRequestPending(pending: boolean): void {
    if (pending === this.permissionRequestPending) return;
    this.permissionRequestPending = pending;
    this.publish({ microphonePermissionPending: pending });
  }

  private publishPermission(permission: VoiceMicrophonePermission): void {
    const patch: Partial<VoiceState> = {};
    if (permission !== this.state.microphonePermission) patch.microphonePermission = permission;
    if (permission !== "undetermined" && this.permissionRequestPending) {
      this.permissionRequestPending = false;
      patch.microphonePermissionPending = false;
    }
    if (Object.keys(patch).length > 0) this.publish(patch);
  }

  private publish(patch: Partial<VoiceState>): void {
    this.state = { ...this.state, ...patch };
    this.options.onState(this.snapshot());
  }
}
