import type {
  Dispose,
  EffectScope,
  LanRoomSession,
  PluginContext,
  PluginDefinition,
  PluginFailure,
  PluginRuntime,
  PluginStagePresentation,
  PluginStorage,
} from "../../core/contracts.js";
import {
  UNDERCOVER_PHASE_LABELS,
  UNDERCOVER_PLUGIN_ID,
  UNDERCOVER_ROLE_LABELS,
  UNDERCOVER_WINNER_LABELS,
  type UndercoverCommand,
  type UndercoverLanStatus,
  type UndercoverPhase,
  type UndercoverPublicState,
  type UndercoverRulesConfig,
} from "../../../../shared/plugin-public/undercover.js";
import { undercoverManifest } from "./manifest.js";
import {
  UndercoverChoreographer,
  defaultAbortableSleep,
  resolveStagePresentation,
} from "./choreography.js";
import { UndercoverEngine, UndercoverRuleError } from "./engine.js";
import {
  UndercoverLanCompanion,
  type UndercoverCompanionActionPayload,
} from "./lan-companion.js";
import {
  isUndercoverSurfaceMode,
  isUndercoverWordLocale,
  readStoredUndercoverRules,
  type RandomIntFn,
} from "./setup.js";
import { UndercoverSpeechCoordinator } from "./speech-coordinator.js";
import { createBareStageError, formatStageMessage } from "../../../../shared/stage-error.js";

const STORAGE_RULES_KEY = "rules_v1";

function toPluginFailure(
  error: unknown,
  defaultStage: string,
  defaultCode = "ERR_UNDERCOVER_RUNTIME",
): PluginFailure {
  if (error instanceof UndercoverRuleError) {
    return { stage: error.stage, code: error.code, reason: error.reason };
  }
  if (error && typeof error === "object") {
    const rec = error as { stage?: unknown; code?: unknown; reason?: unknown; message?: unknown };
    const stage = typeof rec.stage === "string" && rec.stage ? rec.stage : defaultStage;
    const code = typeof rec.code === "string" || typeof rec.code === "number"
      ? rec.code
      : defaultCode;
    const reason = typeof rec.reason === "string" && rec.reason
      ? rec.reason
      : typeof rec.message === "string" && rec.message
        ? rec.message
        : String(error);
    return { stage, code, reason };
  }
  return { stage: defaultStage, code: defaultCode, reason: String(error) };
}

function rethrowWithStage(error: unknown, defaultStage: string, defaultCode?: string): never {
  if (error instanceof UndercoverRuleError) throw error;
  const failure = toPluginFailure(error, defaultStage, defaultCode);
  throw Object.assign(
    error instanceof Error ? error : new Error(formatStageMessage(failure)),
    { stage: failure.stage, code: failure.code, reason: failure.reason },
  );
}

function closeVoiceToStandby(phase: UndercoverPhase): boolean {
  return phase === "round_intro" || phase === "voting" || phase === "vote_reveal" || phase === "game_over";
}

export interface UndercoverPluginOptions {
  readonly randomInt?: RandomIntFn;
  readonly now?: () => number;
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  readonly speakerTickMs?: number;
}

export function undercoverDefinition(
  options: UndercoverPluginOptions = {},
): PluginDefinition<UndercoverPublicState, UndercoverCommand> {
  return {
    manifest: undercoverManifest,
    initialState: (storage: PluginStorage) => {
      const rules = readStoredUndercoverRules(storage);
      const engine = new UndercoverEngine({
        initialRules: rules,
        randomInt: options.randomInt,
        now: options.now,
      });
      return { ...engine.projectPublicState(), stageInputId: null };
    },
    create: (ctx) => new UndercoverPluginRuntime(ctx, options),
  };
}

export class UndercoverPluginRuntime
  implements PluginRuntime<UndercoverCommand, UndercoverPublicState>
{
  private readonly engine: UndercoverEngine;
  private readonly choreographer: UndercoverChoreographer;
  private readonly lanCompanion: UndercoverLanCompanion;
  private readonly speechCoordinator: UndercoverSpeechCoordinator;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly now: () => number;
  private readonly speakerTickMs: number;

  private matchStageScope: EffectScope | null = null;
  private stagePresentationDispose: Dispose | null = null;
  private lastPresentationJson = "";

  private lanScope: EffectScope | null = null;
  private lanSession: LanRoomSession | null = null;
  private lanError: string | null = null;
  private lastLanPort: number | undefined = undefined;

  private speakerInterval: ReturnType<typeof setInterval> | null = null;
  private hostPaused = false;
  private appForegroundActive = true;
  // 每次暂停、退后台或重开舞台都递增 epoch，使旧控制面发出的命令和延迟任务立即失效。
  private stageInputEpoch = 0;
  private stageInputVersion = 0;
  private stageInputContext?: string;

  // 所有命令——包括 LAN 认证动作——共享一条队列，保证引擎状态只按单一顺序推进。
  private opQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly ctx: PluginContext<UndercoverPublicState>,
    private readonly options: UndercoverPluginOptions = {},
  ) {
    this.sleep = options.sleep ?? defaultAbortableSleep;
    this.now = options.now ?? (() => Date.now());
    this.speakerTickMs = options.speakerTickMs ?? 1000;

    this.engine = new UndercoverEngine({
      initialRules: readStoredUndercoverRules(ctx.storage),
      randomInt: options.randomInt,
      now: this.now,
    });

    this.choreographer = new UndercoverChoreographer({
      face: ctx.face,
      pluginScope: ctx.scope,
    });

    this.lanCompanion = new UndercoverLanCompanion({
      engine: this.engine,
      isPaused: () => this.hostPaused,
      onClaimsChanged: () => this.syncPublicState(),
      onAuthenticatedAction: async (seat, payload) => {
        await this.enqueueOperation(() => {
          // 暂停判定必须落在串行执行处：UI 收起时点的提交可能才排到队头。
          if (this.hostPaused) {
            throw new UndercoverRuleError(
              "lan_action",
              "ERR_UNDERCOVER_PAUSED",
              "主持人已暂停对局，恢复后才能提交",
            );
          }
          return this.handleCompanionAction(seat, payload);
        });
      },
    });

    this.speechCoordinator = new UndercoverSpeechCoordinator({
      ai: ctx.ai,
      pluginId: UNDERCOVER_PLUGIN_ID,
      isPaused: () => this.hostPaused,
      sleep: (ms, signal) => this.sleep(ms, signal),
      onStatusChange: () => this.syncPublicState(),
      onSpeechFailure: (failure) => this.ctx.setLastError(failure),
    });
  }

  async start(): Promise<void> {
    // 1. Host top-right "Exit Stage" synchronization
    this.ctx.stage?.onHostExit(() => {
      this.setHostPaused(true);
      ++this.stageInputEpoch;
      this.engine.concealPrivateControls();
      this.syncPublicState();
      void this.enqueueOperation(() => this.handleHostStageExited());
    }, this.ctx.scope);

    // 2. Foreground/background synchronization for clocks, pauses and LAN recovery
    this.ctx.onAppForegroundChange?.((active) => {
      this.appForegroundActive = active;
      if (!active) {
        ++this.stageInputEpoch;
        this.engine.concealPrivateControls();
        if (!this.hostPaused) this.engine.setPaused(true);
        this.stopSpeakerClock();
        this.syncPublicState();
      }
      void this.enqueueOperation(() => this.handleForegroundChanged(active));
    }, this.ctx.scope);

    this.ctx.scope.onDispose(async () => {
      await this.teardownAllSubScopes({ clearLanTokens: false });
    });

    this.syncSpeakerClockForCurrentPhase();
    this.syncPublicState();
  }

  async stop(): Promise<void> {
    this.speechCoordinator.bumpEpoch();
    this.ctx.stage?.setResumableSession(null);
    await this.teardownAllSubScopes({ clearLanTokens: true });
    this.engine.exitToIdle();
    this.setHostPaused(false);
    this.syncPublicState();
  }

  async configure(values: Record<string, string>): Promise<void> {
    const patch: Partial<UndercoverRulesConfig> = {};
    const numeric = (key: keyof UndercoverRulesConfig, value: string | undefined) => {
      if (value === undefined || value.trim() === "") return;
      const num = Number(value);
      if (Number.isInteger(num)) {
        (patch as Record<string, unknown>)[key] = num;
      }
    };
    numeric("playerCount", values.playerCount);
    numeric("undercoverCount", values.undercoverCount);
    numeric("blankCount", values.blankCount);
    numeric("speechSeconds", values.speechSeconds);
    if (isUndercoverSurfaceMode(values.surfaceMode)) {
      (patch as { surfaceMode?: UndercoverRulesConfig["surfaceMode"] }).surfaceMode = values.surfaceMode;
    }
    if (isUndercoverWordLocale(values.wordLocale)) {
      (patch as { wordLocale?: UndercoverRulesConfig["wordLocale"] }).wordLocale = values.wordLocale;
    }
    try {
      this.engine.updateRules(patch);
      this.persistRules();
      this.syncPublicState();
      this.syncStagePresentation();
    } catch (error) {
      this.ctx.setLastError(toPluginFailure(error, "configure", "ERR_UNDERCOVER_CONFIGURE"));
      throw rethrowWithStage(error, "configure");
    }
  }

  async handleCommand(command: UndercoverCommand & { stageInputId?: string }): Promise<UndercoverPublicState> {
    return this.enqueueOperation(async () => {
      const currentInput = this.stageInputId();
      const matchAction = command.type === "abort_match_to_lobby" || command.type === "exit_to_idle";
      const stageIndependent = matchAction || command.type === "resume_stage";
      const matchScope = currentInput?.slice(0, currentInput.lastIndexOf("/") + 1);
      // 存在舞台输入时，所有非退出/恢复命令都必须携带当前输入；退出整局允许跨同局 stage 代际。
      if ((!stageIndependent && currentInput !== undefined && command.stageInputId !== currentInput) ||
          (command.stageInputId !== undefined && command.stageInputId !== currentInput &&
            !(matchAction && matchScope && command.stageInputId.startsWith(matchScope)))) {
        throw new UndercoverRuleError(
          "plugin.stage.input",
          "ERR_UNDERCOVER_STALE_INPUT",
          "对局状态已推进，请刷新后再操作",
        );
      }
      try {
        this.ctx.setLastError(undefined);
        await this.dispatchCommand(command);
        return this.ctx.getState();
      } catch (error) {
        const failure = toPluginFailure(error, `command:${command.type}`);
        this.ctx.setLastError(failure);
        return rethrowWithStage(error, failure.stage);
      }
    });
  }

  private enqueueOperation<T>(fn: () => Promise<T> | T): Promise<T> {
    // 队列失败后仍把尾指针恢复为 resolved，否则一次规则错误会让后续所有命令永久拒绝。
    const run = this.opQueue.then(() => fn());
    this.opQueue = run.then(() => undefined, () => undefined);
    return run;
  }

  // ===========================================================================
  // Command Dispatch
  // ===========================================================================

  private async dispatchCommand(command: UndercoverCommand): Promise<void> {
    switch (command.type) {
      case "open_lobby": {
        if (this.engine.getPhase() === "lobby") {
          // 大厅内重复打开是幂等的：UI 的“进入大厅”按钮可能被连点。
          this.lanCompanion.pruneOutOfRangeClaims(this.engine.getPlayerCount());
          await this.ensureMatchStageMounted();
          if (this.engine.getRules().surfaceMode === "lan_companion") {
            await this.ensureLanRoomOpen({ keepExistingTokens: true });
          }
          await this.applyTransition();
          return;
        }
        ++this.stageInputEpoch;
        this.speechCoordinator.bumpEpoch();
        this.setHostPaused(false);
        this.lanCompanion.clearAllClaims();
        this.engine.openLobby();
        this.persistRules();
        this.lanCompanion.pruneOutOfRangeClaims(this.engine.getPlayerCount());
        this.syncResumableSession();
        await this.ensureMatchStageMounted();
        if (this.engine.getRules().surfaceMode === "lan_companion") {
          await this.ensureLanRoomOpen();
        }
        await this.applyTransition();
        return;
      }

      case "update_rules": {
        this.engine.updateRules(command.patch);
        this.lanCompanion.pruneOutOfRangeClaims(this.engine.getPlayerCount());
        this.persistRules();
        if (this.engine.getRules().surfaceMode === "lan_companion" && this.engine.getPhase() !== "idle") {
          await this.ensureLanRoomOpen({ keepExistingTokens: true });
        } else if (command.patch.surfaceMode === "on_device") {
          await this.closeLanRoom({ clearTokens: true });
        }
        this.syncPublicState();
        this.syncStagePresentation();
        return;
      }

      case "start_match": {
        this.engine.startMatch();
        await this.ensureMatchStageMounted();
        await this.applyTransition("请依次查看自己的词。");
        return;
      }

      case "set_seat_nickname": {
        this.engine.setNickname(command.seat, command.nickname);
        this.syncPublicState();
        return;
      }

      case "set_deal_reveal": {
        this.engine.revealDealForSeat(command.seat, command.unlocked);
        this.syncPublicState();
        return;
      }

      case "confirm_deal": {
        const previousPhase = this.engine.getPhase();
        this.engine.confirmDeal(command.seat);
        const announcement = previousPhase === "dealing" && this.engine.getPhase() === "round_intro"
          ? this.roundIntroAnnouncement()
          : undefined;
        await this.applyTransition(announcement);
        return;
      }

      case "finish_dealing": {
        const previousPhase = this.engine.getPhase();
        this.engine.finishDealing();
        const announcement = previousPhase === "dealing" && this.engine.getPhase() === "round_intro"
          ? this.roundIntroAnnouncement()
          : undefined;
        await this.applyTransition(announcement);
        return;
      }

      case "start_speaking": {
        this.engine.startSpeaking();
        await this.applyTransition(`请 ${this.engine.getSpeakingSeat()} 号开始发言。`);
        return;
      }

      case "next_speaker": {
        const seat = this.engine.getSpeakingSeat();
        this.engine.nextSpeaker();
        const announcement = this.engine.getPhase() === "voting"
          ? "发言结束，请开始投票。"
          : `请 ${this.engine.getSpeakingSeat()} 号发言。`;
        await this.applyTransition(seat === null ? undefined : announcement);
        return;
      }

      case "start_voting": {
        this.engine.startVoting();
        await this.applyTransition("请开始投票。");
        return;
      }

      case "add_host_vote": {
        this.engine.addHostVote(command.targetSeat);
        this.syncPublicState();
        return;
      }

      case "remove_host_vote": {
        this.engine.removeHostVote(command.targetSeat);
        this.syncPublicState();
        return;
      }

      case "close_voting": {
        this.engine.closeVoting();
        await this.applyTransition(this.voteResultAnnouncement());
        return;
      }

      case "next_round": {
        this.engine.nextRound();
        await this.applyTransition(this.roundIntroAnnouncement());
        return;
      }

      case "play_again": {
        this.engine.playAgain();
        this.speechCoordinator.bumpEpoch();
        await this.ensureMatchStageMounted();
        if (this.engine.getRules().surfaceMode === "lan_companion") {
          await this.ensureLanRoomOpen({ keepExistingTokens: true });
        }
        await this.applyTransition();
        return;
      }

      case "abort_match_to_lobby": {
        ++this.stageInputEpoch;
        this.speechCoordinator.bumpEpoch();
        this.setHostPaused(false);
        this.engine.abortToLobby();
        this.lanCompanion.pruneOutOfRangeClaims(this.engine.getPlayerCount());
        this.syncResumableSession();
        await this.ensureMatchStageMounted();
        if (this.engine.getRules().surfaceMode === "lan_companion") {
          await this.ensureLanRoomOpen({ keepExistingTokens: true });
        }
        await this.applyTransition();
        return;
      }

      case "exit_to_idle": {
        ++this.stageInputEpoch;
        this.speechCoordinator.resetForIdle();
        this.setHostPaused(false);
        await this.teardownAllSubScopes({ clearLanTokens: true });
        this.engine.exitToIdle();
        this.syncResumableSession();
        this.syncPublicState();
        this.syncStagePresentation();
        return;
      }

      case "resume_stage": {
        this.setHostPaused(false);
        this.syncResumableSession();
        if (this.engine.getPhase() === "idle") {
          this.engine.openLobby();
          await this.ensureMatchStageMounted();
          if (this.engine.getRules().surfaceMode === "lan_companion") {
            await this.ensureLanRoomOpen({ keepExistingTokens: true });
          }
          await this.applyTransition();
          return;
        }
        await this.ensureMatchStageMounted();
        await this.resumeActivePhaseSideEffects();
        return;
      }

      case "set_paused": {
        ++this.stageInputEpoch;
        this.setHostPaused(command.paused);
        if (command.paused) this.engine.concealPrivateControls();
        this.speechCoordinator.bumpEpoch();
        this.syncResumableSession();
        await this.applyTransition();
        return;
      }

      case "set_host_voice_muted": {
        this.speechCoordinator.setMutedByHost(command.muted);
        this.syncPublicState();
        return;
      }

      case "replay_last_speech": {
        await this.speechCoordinator.replayLast(this.engine.getPhase() === "dealing");
        this.syncPublicState();
        return;
      }

      case "release_lan_seat": {
        this.lanCompanion.releaseSeatToken(command.seat);
        this.lanCompanion.pruneOutOfRangeClaims(this.engine.getPlayerCount());
        this.syncPublicState();
        return;
      }
    }
  }

  private async handleCompanionAction(
    seat: number,
    payload: UndercoverCompanionActionPayload,
  ): Promise<void> {
    switch (payload.action) {
      case "ready": {
        const previousPhase = this.engine.getPhase();
        this.engine.confirmDeal(seat);
        const announcement = previousPhase === "dealing" && this.engine.getPhase() === "round_intro"
          ? this.roundIntroAnnouncement()
          : undefined;
        await this.applyTransition(announcement);
        return;
      }
      case "vote": {
        this.engine.castLanVote(seat, payload.targetSeat);
        this.syncPublicState();
        return;
      }
    }
  }

  private roundIntroAnnouncement(): string | undefined {
    const startSeat = this.engine.projectPublicState().speakingOrder[0];
    return startSeat === undefined ? undefined : `第 ${this.engine.getRound()} 轮开始，从 ${startSeat} 号开始发言。`;
  }

  private voteResultAnnouncement(): string | undefined {
    const state = this.engine.projectPublicState();
    if (state.phase === "game_over") {
      return state.winner ? `游戏结束，${UNDERCOVER_WINNER_LABELS[state.winner]["zh-CN"]}。` : "游戏结束。";
    }
    if (state.lastEliminated) {
      return `${state.lastEliminated.seat} 号被投出，身份是${UNDERCOVER_ROLE_LABELS[state.lastEliminated.role]["zh-CN"]}。`;
    }
    return "本轮平票，无人出局，进入下一轮。";
  }

  private async applyTransition(announcement?: string): Promise<void> {
    this.syncPublicState();
    this.syncStagePresentation();
    this.choreographer.applyPhaseAtmosphere(this.engine.getPhase());
    this.syncSpeakerClockForCurrentPhase();
    if (announcement) {
      void this.speechCoordinator
        .speakSequential({
          text: announcement,
          contextNote: `[${UNDERCOVER_PLUGIN_ID}] 主持人播报`,
          closeToStandbyOnComplete: closeVoiceToStandby(this.engine.getPhase()),
        })
        .catch(error => {
          this.ctx.setLastError(toPluginFailure(error, "speech", "ERR_UNDERCOVER_SPEECH"));
        });
    }
  }

  private async handleForegroundChanged(active: boolean): Promise<void> {
    if (!active) {
      // 退后台立即停掉会持续推进的计时与播报，并关闭 LAN 端口；座位 token 保留以便回到前台续接。
      this.speechCoordinator.cancelDealingSpeech();
      this.stopSpeakerClock();
      await this.closeLanRoom({ clearTokens: false });
      this.syncPublicState();
      return;
    }
    if (!this.hostPaused) {
      this.engine.setPaused(false);
    }
    if (this.hostPaused || this.engine.getPhase() === "idle") {
      this.syncPublicState();
      return;
    }
    if (this.matchStageScope?.active) {
      await this.choreographer.ensureMatchLeases(this.matchStageScope);
      this.choreographer.applyPhaseAtmosphere(this.engine.getPhase());
    }
    if (this.engine.getRules().surfaceMode === "lan_companion") {
      if (this.lanSession) {
        try {
          if (this.lanSession.refreshAddressesAsync) {
            const info = await this.lanSession.refreshAddressesAsync();
            if (info.port > 0) this.lastLanPort = info.port;
          } else {
            this.lanSession.refreshAddresses();
          }
          this.lanError = null;
          this.lanSession.notifyRevision(this.engine.getRevision());
        } catch (error) {
          const failure = toPluginFailure(error, "lan_rebind", "ERR_LAN_ROOM_REBIND_FAILED");
          this.lanError = formatStageMessage(failure);
          this.ctx.setLastError(failure);
        }
      } else {
        try {
          const session = await this.ensureLanRoomOpen({ keepExistingTokens: true });
          session.notifyRevision(this.engine.getRevision());
        } catch {
          // ensureLanRoomOpen already records this.lanError and this.ctx.setLastError
        }
      }
    }
    this.syncSpeakerClockForCurrentPhase();
    this.syncPublicState();
  }

  private async ensureMatchStageMounted(): Promise<void> {
    if (!this.matchStageScope || !this.matchStageScope.active) {
      // 每次真正进入舞台都换新子 scope，旧 presentation 与 face lease 随旧 scope 一起失效。
      this.matchStageScope = this.ctx.forkScope("undercover-match-stage");
    }
    await this.choreographer.ensureMatchLeases(this.matchStageScope);
    this.syncPublicState();
    this.syncStagePresentation();
  }

  private async resumeActivePhaseSideEffects(): Promise<void> {
    this.syncPublicState();
    this.choreographer.applyPhaseAtmosphere(this.engine.getPhase());
    this.syncSpeakerClockForCurrentPhase();
    if (this.engine.getRules().surfaceMode === "lan_companion" && this.engine.getPhase() !== "idle") {
      try {
        const session = await this.ensureLanRoomOpen({ keepExistingTokens: true });
        session.notifyRevision(this.engine.getRevision());
      } catch {
        // ensureLanRoomOpen already records this.lanError and this.ctx.setLastError
      }
    }
    this.syncStagePresentation();
    this.syncPublicState();
  }

  private syncStagePresentation(): void {
    if (!this.ctx.stage) return;
    if (this.hostPaused || this.engine.getPhase() === "idle") {
      if (this.stagePresentationDispose) {
        void this.stagePresentationDispose();
        this.stagePresentationDispose = null;
      }
      this.lastPresentationJson = "";
      return;
    }

    const desired: PluginStagePresentation | null = resolveStagePresentation({
      phase: this.engine.getPhase(),
      surfaceMode: this.engine.getRules().surfaceMode,
    });
    const serialized = JSON.stringify(desired);
    const currentHostJson = JSON.stringify(this.ctx.stage.currentPresentation());
    if (
      serialized === this.lastPresentationJson &&
      currentHostJson === serialized &&
      this.stagePresentationDispose
    ) {
      return;
    }

    if (this.stagePresentationDispose) {
      void this.stagePresentationDispose();
      this.stagePresentationDispose = null;
    }
    this.lastPresentationJson = serialized;

    if (desired && this.matchStageScope?.active) {
      this.stagePresentationDispose = this.ctx.stage.usePresentation(desired, this.matchStageScope);
    }
  }

  // ===========================================================================
  // LAN Room Lifecycle
  // ===========================================================================

  private async ensureLanRoomOpen(options?: { readonly keepExistingTokens?: boolean }): Promise<LanRoomSession> {
    if (this.lanSession) {
      this.lanError = null;
      return this.lanSession;
    }
    if (!this.ctx.lan) {
      const failure: PluginFailure = {
        stage: "lan_open",
        code: "ERR_LAN_CAPABILITY_UNAVAILABLE",
        reason: "当前宿主未注入局域网房间能力（network.lan_room）",
      };
      this.lanError = failure.reason;
      this.ctx.setLastError(failure);
      throw createBareStageError(failure);
    }

    const scope = this.ctx.forkScope("undercover-lan-room");
    this.lanScope = scope;
    try {
      const session = await this.ctx.lan.openRoom({
        scope,
        // 恢复同一局时沿用端口，尽量让仍开着副屏的设备自动重连；座位 token 仍独立校验。
        preferredPort: options?.keepExistingTokens ? this.lastLanPort : undefined,
        onRequest: (req) => this.lanCompanion.handleHttpRequest(req),
      });
      this.lanSession = session;
      this.lastLanPort = session.port;
      this.lanError = null;
      scope.onDispose(() => {
        if (this.lanSession === session) this.lanSession = null;
      });
      return session;
    } catch (error) {
      this.lanScope = null;
      await scope.dispose();
      const failure = toPluginFailure(error, "lan_open");
      this.lanError = failure.reason;
      this.ctx.setLastError(failure);
      return rethrowWithStage(error, "lan_open");
    }
  }

  private async closeLanRoom(options?: { readonly clearTokens?: boolean }): Promise<void> {
    const session = this.lanSession;
    this.lanSession = null;
    if (session) {
      // 先关闭原生 session，再销毁 room scope；scope 清理不应依赖 socket 同步倒序。
      await session.close().catch(() => {});
    }
    const scope = this.lanScope;
    this.lanScope = null;
    if (scope) await scope.dispose();
    if (options?.clearTokens !== false) this.lanCompanion.clearAllClaims();
  }

  // ===========================================================================
  // Host Exit, Speaker Clock & Voice
  // ===========================================================================

  private async handleHostStageExited(): Promise<void> {
    this.setHostPaused(true);
    this.engine.concealPrivateControls();
    this.speechCoordinator.bumpEpoch();
    this.stopSpeakerClock();
    if (this.stagePresentationDispose) {
      await this.stagePresentationDispose();
      this.stagePresentationDispose = null;
    }
    this.lastPresentationJson = "";
    await this.choreographer.releaseMatchLeases();
    if (this.matchStageScope) {
      const ms = this.matchStageScope;
      this.matchStageScope = null;
      await ms.dispose();
    }
    this.syncPublicState();
  }

  private setHostPaused(paused: boolean): void {
    if (this.hostPaused === paused) return;
    this.hostPaused = paused;
    this.engine.setPaused(paused);
    this.engine.markPublicStateChanged();
  }

  private syncSpeakerClockForCurrentPhase(): void {
    const shouldRun =
      this.appForegroundActive &&
      !this.hostPaused &&
      this.engine.getPhase() === "speaking";
    if (shouldRun) {
      this.startSpeakerClock();
    } else {
      this.stopSpeakerClock();
    }
  }

  private startSpeakerClock(): void {
    if (this.speakerInterval || this.speakerTickMs <= 0) return;
    this.speakerInterval = setInterval(() => {
      if (this.hostPaused || !this.appForegroundActive) return;
      const { expired } = this.engine.tick(this.now());
      if (expired) {
        // 计时到 0 只提示，不自动切人：主持人决定何时推进。
        void this.speechCoordinator
          .speakSequential({
            text: "发言时间到，请主持人推进下一位。",
            contextNote: `[${UNDERCOVER_PLUGIN_ID}] 计时提示`,
          })
          .catch(error => {
            this.ctx.setLastError(toPluginFailure(error, "speech_timer", "ERR_UNDERCOVER_SPEECH"));
          });
      }
      this.syncPublicState();
    }, this.speakerTickMs);
  }

  private stopSpeakerClock(): void {
    if (!this.speakerInterval) return;
    clearInterval(this.speakerInterval);
    this.speakerInterval = null;
  }

  private persistRules(): void {
    this.ctx.storage.set(STORAGE_RULES_KEY, this.engine.getRules());
  }

  private syncResumableSession(): void {
    if (!this.ctx.stage) return;
    const phase = this.engine.getPhase();
    const canResumeFromPause = this.hostPaused && phase !== "idle" && phase !== "lobby";
    if (!canResumeFromPause) {
      this.ctx.stage.setResumableSession(null);
      return;
    }
    const phaseLabel = UNDERCOVER_PHASE_LABELS[phase]["zh-CN"];
    const subtitle = phase === "game_over"
      ? phaseLabel
      : `第 ${Math.max(1, this.engine.getRound())} 轮 · ${phaseLabel}`;
    this.ctx.stage.setResumableSession({
      title: "谁是卧底",
      subtitle,
      badgeText: phase === "game_over" ? "查看结算" : "继续主持",
      onResume: async () => {
        await this.handleCommand({ type: "resume_stage" });
      },
    });
  }

  private syncPublicState(): void {
    if (this.lanSession) this.lastLanPort = this.lanSession.port;
    const lanAddr = this.lanSession
      ? { baseUrl: this.lanSession.baseUrl, lanIpv4: this.lanSession.lanIpv4, port: this.lanSession.port }
      : { baseUrl: null, lanIpv4: null, port: null };
    const lanStatus: UndercoverLanStatus = {
      active: this.lanSession !== null,
      baseUrl: lanAddr.baseUrl,
      lanIpv4: lanAddr.lanIpv4,
      port: lanAddr.port,
      claimedSeats: this.lanCompanion.claimedSeats(),
      readySeats: this.lanCompanion.readySeats(),
      error: this.lanError,
    };

    const voiceStatus = this.speechCoordinator.status();
    const nextState = this.engine.projectPublicState({
      lan: lanStatus,
      hostPaused: this.hostPaused,
      voiceStatus,
      lastHostSpeech: voiceStatus.lastSpokenText ?? "",
    });

    // stageInputId 随整个公开快照下发；每个控制按钮只能提交它看到的那一代输入。
    this.ctx.setState({ ...nextState, stageInputId: this.stageInputId() ?? null });
    this.syncResumableSession();
    this.lanCompanion.noteRevision(nextState.revision);
    this.lanSession?.notifyRevision(nextState.revision);
  }

  private stageInputId(): string | undefined {
    // context 捕获阶段与私有操作上下文；stageInputVersion 在 context 变化时递增，避免仅凭字符串复用旧权限。
    const context = this.appForegroundActive && !this.hostPaused && this.matchStageScope?.active
      ? JSON.stringify([this.matchStageScope.id, this.stageInputEpoch, ...this.engine.stageInputContext()])
      : undefined;
    if (context !== this.stageInputContext) {
      this.stageInputContext = context;
      ++this.stageInputVersion;
    }
    return context === undefined
      ? undefined
      : `${this.matchStageScope?.id}/${this.stageInputEpoch}/${this.stageInputVersion}`;
  }

  private async teardownAllSubScopes(options?: { readonly clearLanTokens?: boolean }): Promise<void> {
    // 从内到外依次释放计时、播报、LAN、舞台与 face lease。
    this.stopSpeakerClock();
    this.speechCoordinator.bumpEpoch();
    await this.closeLanRoom({ clearTokens: options?.clearLanTokens ?? true });
    if (this.stagePresentationDispose) {
      await this.stagePresentationDispose();
      this.stagePresentationDispose = null;
    }
    this.lastPresentationJson = "";
    await this.choreographer.releaseMatchLeases();
    if (this.matchStageScope) {
      const ms = this.matchStageScope;
      this.matchStageScope = null;
      await ms.dispose();
    }
  }
}

export { UndercoverSpeechCoordinator } from "./speech-coordinator.js";
export { UndercoverEngine, UndercoverRuleError } from "./engine.js";
export {
  UNDERCOVER_DYNAMIC_FACE_RECIPES,
  UndercoverChoreographer,
  resolveStagePresentation,
} from "./choreography.js";
export { UndercoverLanCompanion, renderCompanionMobileHtml } from "./lan-companion.js";
export {
  DEFAULT_UNDERCOVER_RULES,
  readStoredUndercoverRules,
  recommendedUndercoverRules,
  validateUndercoverRules,
} from "./setup.js";
export { selectWordPair, validateWordDeck } from "./words.js";
