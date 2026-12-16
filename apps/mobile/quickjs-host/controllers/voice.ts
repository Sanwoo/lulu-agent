import type { AppLocale } from "../../shared/i18n/messages.js";
import { randomUUID } from "node:crypto";
import type { UserActionRef } from "@lulu/contracts";
import type { MobileRuntime } from "../../business/application.js";
import type { Vault } from "../../business/vault.js";
import { VoiceRuntime, VoiceExpressionOverlay, VoiceTaskCoordinator } from "../../business/voice/index.js";
import type { FaceExpression } from "@lulu/runtime/face";
import type { VoiceAudioPort, VoiceSocket } from "../../business/voice/types.js";
import type { VoiceControl, VoiceView } from "../../shared/protocol/index.js";
import type { AppPreferences } from "../../shared/preferences.js";
import type { ForegroundTasks } from "./tasks.js";
import { connectWebSocket } from "../adapters/websocket.js";
import { createBareStageError } from "../../shared/stage-error.js";

declare const __lulu_audio: VoiceAudioPort | undefined;

/** 电平广播间隔：约 15Hz，足以让波形柱跟手，又不至于每个 20ms 音频节拍都发一次。 */
const LEVEL_INTERVAL_MS = 66;

export function platformAudio() {
  return typeof __lulu_audio === "undefined" ? undefined : __lulu_audio;
}

/** Binds the shared voice supervisor and task coordinator to the app's business thread. */
export class VoiceController {
  readonly voice: VoiceRuntime;
  readonly tasks: VoiceTaskCoordinator;
  readonly expression: VoiceExpressionOverlay;
  private level = 0;
  // 电平由 LiveVoiceSession 以 50Hz 上报，但只有波形柱需要它；按 ~15Hz 节流，
  // 避免每个音频节拍都广播事件并触发整棵 UI 树重渲染。
  private levelTimer?: ReturnType<typeof setTimeout>;
  private lastLevelPublish = 0;
  private foreground = false;
  private space: "face" | "voice" | "other" = "face";
  private language: AppLocale = "zh-CN";
  private configuration: VoiceView["configuration"];
  private readonly publish: (view: VoiceView) => void;
  private readonly publishLevel: (level: number) => void;
  private requestId?: string;

  constructor(options: {
    runtime: MobileRuntime; audio: VoiceAudioPort; vault: Vault; foregroundTask: ForegroundTasks;
    preferences: () => AppPreferences; publish: (view: VoiceView) => void;
    publishLevel: (level: number) => void; signingIn: () => boolean;
    previewInput: () => Promise<Uint8Array>;
    connect?: (url: string, options: { headers: Record<string, string>; signal?: AbortSignal }) => Promise<VoiceSocket>;
    onExpressionChange: (expression: FaceExpression | null) => void;
    report: (stage: string, error: unknown) => void;
  }) {
    const { runtime, audio, vault, foregroundTask, preferences, signingIn, report } = options;
    this.publish = options.publish;
    this.publishLevel = options.publishLevel;
    const action = (): UserActionRef => {
      const now = Date.now();
      // 语音发起的任务没有 UI 点击事件；由宿主生成一个短时有效的显式动作凭据。
      return { event_id: `voice_${randomUUID()}`, ui_session_id: runtime.uiSessionId, kind: "tap",
        captured_at: new Date(now).toISOString(), expires_at: new Date(now + 10_000).toISOString() };
    };
    this.tasks = new VoiceTaskCoordinator({
      defaultLanguage: () => this.language,
      isExternalBusy: () => foregroundTask.snapshot().pending || runtime.agent.models.isBusy,
      sendRunningTaskMessage: (taskId, input, behavior) => runtime.agent.sendMessage(taskId, input, behavior, action()),
      runTask: (prompt, hooks, traceContext) => {
        // 语音任务只允许在前台语音会话期间准入；离开前台后协调器不能再创建新任务。
        if (!this.foreground) throw createBareStageError({
          stage: "voice.task.start",
          code: "ERR_VOICE_INACTIVE",
          reason: "Voice task admission ended with the foreground session",
        });
        const request = action();
        const result = foregroundTask.runVoice(prompt, request, {
          language: this.language, approvalMode: preferences().taskApprovalMode, traceContext, onStep: hooks.onStep,
        });
        this.requestId = request.event_id;
        return result;
      },
      cancelRunningTask: async () => {
        const current = foregroundTask.snapshot();
        // 只取消本语音控制器发起的任务，不能用语音打断误伤用户在文本界面启动的轮次。
        return current.pending && current.requestId && current.requestId === this.requestId
          ? (await foregroundTask.stop(current.requestId)).confirmed : false;
      },
      onContextNote: note => this.voice.setContextNote(note),
      onNotice: notice => {
        let details: ReturnType<typeof runtime.agent.history.details> | undefined;
        if (notice.taskId) {
          try { details = runtime.agent.history.details(notice.taskId); }
          catch (error) { report("voice.notice.task_details", error); }
        }
        const trace = details?.trace;
        const traceContext = trace && details ? { traceId: trace.traceId, parentSpanId: trace.spanId,
          traceName: notice.traceContext?.traceName ?? "agent.run",
          sessionId: notice.traceContext?.sessionId ?? details.sessionId } : notice.traceContext;
        if (traceContext) runtime.tracer.start("voice.notice", "span", traceContext, {
          "langfuse.observation.input": notice,
        }).end({ "langfuse.observation.output": { status: "queued" } });
        this.voice.enqueueNotice({ ...notice, traceContext });
      },
    });
    this.expression = new VoiceExpressionOverlay(options.onExpressionChange);
    this.voice = new VoiceRuntime({
      vault, audio, connect: options.connect ?? connectWebSocket, tracer: runtime.tracer,
      previewInput: options.previewInput,
      defaultLanguage: () => this.language,
      conversationId: () => runtime.agent.voiceConversationId(),
      conversationStore: runtime.voiceConversations,
      canAutoStandby: () => this.foreground && this.space !== "other" && !signingIn(),
      onState: state => {
        // 离开聆听或播报阶段后音频电平不再有意义，清零避免 UI 残留旧波形。
        if (state.phase !== "listening" && state.phase !== "speaking") this.setLevel(0);
        this.publish(this.snapshot());
      },
      onAudioLevel: level => this.setLevel(level),
      onConversationActivity: () => runtime.agent.touchVoiceConversation(),
      taskBridge: this.tasks,
      expression: this.expression,
      home: () => runtime.home.voiceHome(),
      schedule: () => runtime.schedule.voiceSchedule(),
      isQuietHoursNow: () => runtime.schedule.isQuietHoursNow(),
      initialPluginContext: () => runtime.plugins.ambientVoiceContext(),
      pluginVoiceTools: () => runtime.plugins.voiceTools(),
      evaluateVoiceToolCall: call => runtime.plugins.evaluateVoiceToolCall(call),
      evaluateVoiceUserTurn: text => runtime.plugins.evaluateVoiceUserTurn(text),
      assembleVoiceTurn: text => runtime.plugins.assembleVoiceTurn(text),
      redactSecrets: text => runtime.redactSecrets(text),
    });
    this.configuration = this.voice.configuration();
    runtime.plugins.setAiBridge({
      speak: request => this.voice.speak(request),
      listenUntil: (deadline, signal) => this.voice.listenUntil(deadline, signal),
      onVoiceContextUpdated: note => this.voice.setPluginContext(note, true),
      onVoiceToolsUpdated: () => this.voice.refreshPluginVoiceTools(),
    });
  }

  snapshot(): VoiceView {
    return { state: this.voice.snapshot(), configuration: this.configuration };
  }

  /**
   * 50Hz 的原始电平只在波形柱上有意义。合并到约 15Hz，通过独立的
   * `voice.level` 事件发送；它不进入快照，避免高频更新触发整棵 UI 树。
   */
  private setLevel(level: number): void {
    this.level = level;
    if (this.levelTimer !== undefined) return;
    const elapsed = Date.now() - this.lastLevelPublish;
    const wait = Math.max(0, LEVEL_INTERVAL_MS - elapsed);
    this.levelTimer = setTimeout(() => {
      this.levelTimer = undefined;
      this.lastLevelPublish = Date.now();
      this.publishLevel(this.level);
    }, wait);
    this.levelTimer.unref?.();
  }

  private stopLevelTimer(): void {
    if (this.levelTimer === undefined) return;
    clearTimeout(this.levelTimer);
    this.levelTimer = undefined;
  }

  refreshCredentials(providerId?: string) {
    this.configuration = this.voice.refreshCredentials(this.foreground && this.space !== "other", providerId);
    this.publish(this.snapshot());
  }

  async control(input: VoiceControl, signingIn: boolean) {
    // 语音控制只在当前前台空间生效；模型登录期间也必须让出麦克风和播放。
    if (!this.foreground || signingIn || this.space === "other") {
      throw createBareStageError({
        stage: "voice.foreground",
        code: "ERR_VOICE_INACTIVE",
        reason: "Voice is available from the foreground face or voice space",
      });
    }
    switch (input.type) {
      case "retryWake": await this.voice.retryWake(); break;
      case "end": this.voice.endSession(); break;
      case "interrupt": this.voice.interrupt(); break;
      case "preview": await this.voice.preview({ voiceId: input.voiceId }); break;
      case "provider": this.voice.selectProvider(input.value); break;
      case "apiKey": this.voice.configure(input.value); break;
      case "voiceId": this.voice.configureVoiceId(input.value); break;
      case "endpoint": this.voice.configureEndpoint(input.value); break;
      case "clear": this.voice.clearCredentials(); break;
      case "mute": this.voice.mute(input.enabled); break;
    }
    this.configuration = this.voice.configuration();
    const latest = this.snapshot();
    this.publish(latest);
    return latest;
  }

  setForeground(active: boolean, signingIn: boolean) {
    this.foreground = active;
    this.reconcile(signingIn);
  }

  setSpace(space: "face" | "voice" | "other", language: AppLocale, signingIn: boolean) {
    this.space = space;
    this.language = language;
    this.reconcile(signingIn);
  }

  private reconcile(signingIn: boolean) {
    // 离开可用空间或开始登录时立即停声；回到 face 空间时结束预览会话。
    if (!this.foreground || signingIn || this.space === "other") {
      this.voice.stopStandby();
      if (this.voice.snapshot().phase !== "idle") this.voice.stop();
      return;
    }
    if (this.space === "face" && this.voice.snapshot().purpose === "preview") {
      this.voice.endSession();
      return;
    }
    const current = this.voice.snapshot();
    if (["standby", "connecting", "listening", "speaking"].includes(current.phase)) return;
    this.voice.refreshMicrophonePermission();
    // 只有空闲、已授权的权限等待或纯权限态错误才自动重建待机；真实失败保持可见等待显式重试。
    if (this.voice.shouldAutoEnterStandby()) {
      void this.voice.enterStandby();
    }
  }

  close() {
    this.stopLevelTimer();
    // 关闭前先把未完成的语音任务标记为外部取消，避免等待一个不会再返回的轮次。
    this.tasks.markExternallyCancelled();
    this.voice.close();
  }

  cancelledByUi(requestId: string) {
    // 仅当被停止的正是语音发起的任务时才通知协调器。
    if (requestId === this.requestId) this.tasks.markExternallyCancelled();
  }
}
