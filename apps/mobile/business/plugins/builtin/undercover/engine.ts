import type {
  UndercoverDealingReveal,
  UndercoverLanStatus,
  UndercoverLastEliminated,
  UndercoverPhase,
  UndercoverPublicState,
  UndercoverPrivateSeatView,
  UndercoverRevealedSeat,
  UndercoverRole,
  UndercoverRoundSummary,
  UndercoverRulesConfig,
  UndercoverVoiceStatus,
  UndercoverWinner,
  UndercoverWinReason,
} from "../../../../shared/plugin-public/undercover.js";
import {
  DEFAULT_UNDERCOVER_RULES,
  validateUndercoverRules,
  type RandomIntFn,
  defaultCsprngInt,
  shuffleSeats,
} from "./setup.js";
import { selectWordPair, type UndercoverWordSelection } from "./words.js";

export class UndercoverRuleError extends Error {
  constructor(
    readonly stage: string,
    readonly code: string,
    readonly reason: string,
    options?: { cause?: unknown },
  ) {
    super(`[stage=${stage} code=${code}] ${reason}`, options);
    this.name = "UndercoverRuleError";
  }
}

interface InternalSeatState {
  readonly seat: number;
  nickname: string;
  alive: boolean;
  dealtConfirmed: boolean;
  role: UndercoverRole | null;
  word: string | null;
  revealedRole: UndercoverRole | null;
}

export interface UndercoverEngineOptions {
  readonly initialRules?: Partial<UndercoverRulesConfig>;
  readonly randomInt?: RandomIntFn;
  readonly now?: () => number;
}

export interface UndercoverPublicExtras {
  readonly lan?: UndercoverLanStatus;
  readonly hostPaused?: boolean;
  readonly voiceStatus?: UndercoverVoiceStatus;
  readonly lastHostSpeech?: string;
}

export interface SpeakingTickResult {
  readonly remainingMs: number;
  readonly expired: boolean;
}

const DEFAULT_LAN: UndercoverLanStatus = {
  active: false,
  baseUrl: null,
  lanIpv4: null,
  port: null,
  claimedSeats: [],
  readySeats: [],
  error: null,
};

const DEFAULT_VOICE: UndercoverVoiceStatus = {
  speaking: false,
  mutedByHost: false,
  lastSpokenText: null,
  lastInterruptedReason: null,
  degradedToSubtitles: false,
};

const ACTIVE_MATCH_PHASES: readonly UndercoverPhase[] = [
  "dealing",
  "round_intro",
  "speaking",
  "voting",
  "vote_reveal",
];

export class UndercoverEngine {
  private readonly randomInt: RandomIntFn;
  private readonly now: () => number;

  private revision = 1;
  private phase: UndercoverPhase = "idle";
  private rules: UndercoverRulesConfig;
  private round = 0;
  private seats: InternalSeatState[] = [];
  private dealingSeat: number | null = null;
  private dealingReveal: UndercoverDealingReveal | null = null;
  private currentSpeakerSeat: number | null = null;
  private speakingOrder: number[] = [];
  private speechRemainingMs = 0;
  private lastTickAtMs: number | null = null;
  private speechExpiryAnnounced = false;
  private roundStartSeat: number | null = null;
  private hostVotes = new Map<number, number>();
  private ballots = new Map<number, number | null>();
  private voteTally: readonly { seat: number; votes: number }[] | null = null;
  private lastEliminated: UndercoverLastEliminated | null = null;
  private winner: UndercoverWinner | null = null;
  private winReason: UndercoverWinReason = null;
  private roundSummaries: UndercoverRoundSummary[] = [];
  private revealedSeats: readonly UndercoverRevealedSeat[] | null = null;
  private paused = false;
  private currentWordPairKey: string | null = null;

  constructor(options: UndercoverEngineOptions = {}) {
    this.randomInt = options.randomInt ?? defaultCsprngInt;
    this.now = options.now ?? (() => Date.now());
    this.rules = { ...DEFAULT_UNDERCOVER_RULES, ...options.initialRules };
  }

  getPhase(): UndercoverPhase {
    return this.phase;
  }

  getRound(): number {
    return this.round;
  }

  getRules(): UndercoverRulesConfig {
    return { ...this.rules };
  }

  getRevision(): number {
    return this.revision;
  }

  getPlayerCount(): number {
    return this.rules.playerCount;
  }

  getDealingCurrentSeat(): number | null {
    return this.dealingSeat;
  }

  getSpeakingSeat(): number | null {
    return this.currentSpeakerSeat;
  }

  isPaused(): boolean {
    return this.paused;
  }

  isMatchActive(): boolean {
    return ACTIVE_MATCH_PHASES.includes(this.phase);
  }

  allSeatsClaimed(claimedSeats: readonly number[]): boolean {
    return this.rules.playerCount > 0 && claimedSeats.length >= this.rules.playerCount;
  }

  markPublicStateChanged(): void {
    this.bumpRevision();
  }

  stageInputContext(): readonly unknown[] {
    return [
      this.phase,
      this.round,
      this.dealingSeat,
      this.currentSpeakerSeat,
      this.ballots.size,
      this.hostVotes.size,
    ];
  }

  updateRules(patch: Partial<UndercoverRulesConfig>): UndercoverRulesConfig {
    // 终局仍在展示已结算座位与揭晓结果；改规则会重建座位并打碎揭晓，必须等再来一局回到大厅。
    if (this.phase !== "idle" && this.phase !== "lobby") {
      throw new UndercoverRuleError(
        "undercover_rules",
        "ERR_UNDERCOVER_INVALID_PHASE",
        this.phase === "game_over"
          ? "终局结果展示期间不能修改规则，请先再来一局回到大厅"
          : `当前阶段 ${this.phase} 不允许修改规则`,
      );
    }
    const next: UndercoverRulesConfig = { ...this.rules, ...patch };
    const validation = validateUndercoverRules(next);
    if (!validation.valid) {
      throw new UndercoverRuleError(validation.stage, validation.code, validation.reason);
    }
    this.rules = next;
    if (this.phase === "lobby") {
      this.rebuildSeats(next.playerCount);
    }
    this.bumpRevision();
    return { ...this.rules };
  }

  openLobby(): void {
    if (this.phase !== "idle" && this.phase !== "game_over") {
      throw new UndercoverRuleError(
        "undercover_lobby",
        "ERR_UNDERCOVER_INVALID_PHASE",
        `当前阶段 ${this.phase} 无法打开大厅`,
      );
    }
    this.phase = "lobby";
    this.round = 0;
    this.rebuildSeats(this.rules.playerCount);
    this.resetMatchFields();
    this.bumpRevision();
  }

  startMatch(): void {
    this.assertNotPaused("undercover_start_match");
    this.assertPhase("lobby", "undercover_start_match");
    const validation = validateUndercoverRules(this.rules);
    if (!validation.valid) {
      throw new UndercoverRuleError(validation.stage, validation.code, validation.reason);
    }
    const selection = selectWordPair(this.rules.wordLocale, this.randomInt, this.currentWordPairKey);
    this.currentWordPairKey = selection.key;
    this.resetMatchFields();
    this.assignRolesAndWords(selection);
    this.phase = "dealing";
    this.dealingSeat = this.rules.surfaceMode === "on_device"
      ? this.seats.find(seat => !seat.dealtConfirmed)?.seat ?? null
      : null;
    this.bumpRevision();
  }

  revealDealForSeat(seat: number, unlocked: boolean): void {
    this.assertNotPaused("undercover_reveal_deal");
    this.assertPhase("dealing", "undercover_reveal_deal");
    if (this.rules.surfaceMode !== "on_device") {
      throw new UndercoverRuleError(
        "undercover_reveal_deal",
        "ERR_UNDERCOVER_NOT_DEALING",
        "扫码模式下词只在玩家自己的手机上展示",
      );
    }
    const target = this.requireSeat(seat, "undercover_reveal_deal");
    if (this.dealingSeat !== null && target.seat !== this.dealingSeat) {
      throw new UndercoverRuleError(
        "undercover_reveal_deal",
        "ERR_UNDERCOVER_INVALID_SEAT",
        `当前发词座位是 ${this.dealingSeat} 号，不能查看 ${seat} 号的词`,
      );
    }
    this.dealingReveal = unlocked ? { seat: target.seat, word: target.role === "blank" ? null : target.word } : null;
    this.bumpRevision();
  }

  confirmDeal(seat: number): void {
    this.assertNotPaused("undercover_confirm_deal");
    const target = this.requireSeat(seat, "undercover_confirm_deal");
    // 幂等判定必须先于阶段校验：同一座位的并发请求可能在队列中晚于下一次推进。
    if (target.dealtConfirmed) return;
    this.assertPhase("dealing", "undercover_confirm_deal");
    if (this.rules.surfaceMode === "on_device" && this.dealingSeat !== null && target.seat !== this.dealingSeat) {
      throw new UndercoverRuleError(
        "undercover_confirm_deal",
        "ERR_UNDERCOVER_INVALID_SEAT",
        `请按顺序确认：当前是 ${this.dealingSeat} 号`,
      );
    }
    target.dealtConfirmed = true;
    this.dealingReveal = null;
    // 扫码模式没有主持端「当前座位」，词只在玩家手机上展示；保持 null 让汇总界面始终可兜底结束发词。
    this.dealingSeat = this.rules.surfaceMode === "on_device" ? this.nextUnconfirmedSeat(target.seat) : null;
    if (this.allDealsConfirmed()) {
      this.dealingSeat = null;
      this.beginRound();
      return;
    }
    this.bumpRevision();
  }

  /** 扫码模式的主持人兜底：未到场或未点确认的玩家按已领词处理，避免对局卡在发牌阶段。 */
  finishDealing(): void {
    this.assertNotPaused("undercover_finish_dealing");
    this.assertPhase("dealing", "undercover_finish_dealing");
    if (this.rules.surfaceMode !== "lan_companion") {
      throw new UndercoverRuleError(
        "undercover_finish_dealing",
        "ERR_UNDERCOVER_INVALID_PHASE",
        "只有扫码模式可以结束发词；本机模式请依次确认座位",
      );
    }
    for (const seat of this.seats) seat.dealtConfirmed = true;
    this.dealingReveal = null;
    this.dealingSeat = null;
    this.beginRound();
  }

  startSpeaking(): void {
    this.assertNotPaused("undercover_start_speaking");
    this.assertPhase("round_intro", "undercover_start_speaking");
    if (this.speakingOrder.length === 0) {
      throw new UndercoverRuleError(
        "undercover_start_speaking",
        "ERR_UNDERCOVER_INVALID_SEAT",
        "当前没有存活玩家可以发言",
      );
    }
    this.phase = "speaking";
    this.currentSpeakerSeat = this.speakingOrder[0]!;
    this.resetSpeechClock();
    this.bumpRevision();
  }

  nextSpeaker(): void {
    this.assertNotPaused("undercover_next_speaker");
    this.assertPhase("speaking", "undercover_next_speaker");
    const index = this.currentSpeakerSeat === null ? -1 : this.speakingOrder.indexOf(this.currentSpeakerSeat);
    const next = index >= 0 ? this.speakingOrder[index + 1] ?? null : this.speakingOrder[0] ?? null;
    if (next !== null) {
      this.currentSpeakerSeat = next;
      this.resetSpeechClock();
      this.bumpRevision();
      return;
    }
    this.enterVoting();
  }

  startVoting(): void {
    this.assertNotPaused("undercover_start_voting");
    if (this.phase !== "speaking" && this.phase !== "round_intro") {
      throw new UndercoverRuleError(
        "undercover_start_voting",
        "ERR_UNDERCOVER_INVALID_PHASE",
        `当前阶段 ${this.phase} 不能开始投票`,
      );
    }
    this.enterVoting();
  }

  addHostVote(targetSeat: number): void {
    this.assertNotPaused("undercover_add_host_vote");
    this.assertPhase("voting", "undercover_add_host_vote");
    this.assertHostVoting("undercover_add_host_vote");
    const target = this.requireLivingSeat(targetSeat, "undercover_add_host_vote");
    this.hostVotes.set(target.seat, (this.hostVotes.get(target.seat) ?? 0) + 1);
    this.votesCastChanged();
  }

  removeHostVote(targetSeat: number): void {
    this.assertNotPaused("undercover_remove_host_vote");
    this.assertPhase("voting", "undercover_remove_host_vote");
    this.assertHostVoting("undercover_remove_host_vote");
    this.requireLivingSeat(targetSeat, "undercover_remove_host_vote");
    const current = this.hostVotes.get(targetSeat) ?? 0;
    if (current <= 0) {
      throw new UndercoverRuleError(
        "undercover_remove_host_vote",
        "ERR_UNDERCOVER_INVALID_SEAT",
        `${targetSeat} 号当前没有可撤销的票`,
      );
    }
    if (current === 1) this.hostVotes.delete(targetSeat);
    else this.hostVotes.set(targetSeat, current - 1);
    this.bumpRevision();
  }

  castLanVote(voterSeat: number, targetSeat: number | null): void {
    this.assertNotPaused("undercover_lan_vote");
    this.assertPhase("voting", "undercover_lan_vote");
    if (this.rules.surfaceMode !== "lan_companion") {
      throw new UndercoverRuleError(
        "undercover_lan_vote",
        "ERR_UNDERCOVER_INVALID_PHASE",
        "本机模式不接受扫码投票",
      );
    }
    const voter = this.requireLivingSeat(voterSeat, "undercover_lan_vote");
    if (targetSeat !== null) {
      const target = this.requireLivingSeat(targetSeat, "undercover_lan_vote");
      if (target.seat === voter.seat) {
        throw new UndercoverRuleError(
          "undercover_lan_vote",
          "ERR_UNDERCOVER_SELF_VOTE",
          `${voterSeat} 号不能投自己`,
        );
      }
    }
    if (this.ballots.has(voter.seat) && this.ballots.get(voter.seat) === targetSeat) {
      // 同一目标的重复提交视为幂等：玩家双击或弱网重试不应报错。
      return;
    }
    this.ballots.set(voter.seat, targetSeat);
    this.bumpRevision();
  }

  closeVoting(): void {
    this.assertNotPaused("undercover_close_voting");
    this.assertPhase("voting", "undercover_close_voting");
    const lanMode = this.rules.surfaceMode === "lan_companion";
    // 扫码模式允许主持人提前封票：未提交的存活玩家按弃票处理，不阻塞桌面节奏。
    const tallies = this.computeTallies(lanMode);
    const max = tallies.length > 0 ? Math.max(...tallies.map(item => item.votes)) : 0;
    const leaders = max > 0 ? tallies.filter(item => item.votes === max) : [];
    const tied = leaders.length !== 1;
    let eliminatedSeat: number | null = null;
    let eliminatedRole: UndercoverRole | null = null;
    if (!tied) {
      const eliminated = this.seats.find(seat => seat.seat === leaders[0]!.seat)!;
      eliminated.alive = false;
      eliminated.revealedRole = eliminated.role;
      eliminatedSeat = eliminated.seat;
      eliminatedRole = eliminated.role;
      this.lastEliminated = { seat: eliminated.seat, role: eliminated.role! };
      this.winner = this.evaluateWinner();
    } else {
      this.lastEliminated = null;
      this.winner = null;
    }
    this.voteTally = tallies;
    this.roundSummaries.push({
      round: this.round,
      startSeat: this.roundStartSeat ?? this.speakingOrder[0] ?? 0,
      eliminatedSeat,
      eliminatedRole,
      tied,
      tally: tallies,
    });
    this.currentSpeakerSeat = null;
    this.speakingOrder = [];
    this.speechRemainingMs = 0;
    this.lastTickAtMs = null;
    if (this.winner !== null) {
      this.phase = "game_over";
      this.winReason = this.winner === "civilians"
        ? "all_undercover_camp_eliminated"
        : "undercover_parity";
      this.revealedSeats = this.seats.map(seat => ({
        seat: seat.seat,
        role: seat.role!,
        word: seat.role === "blank" ? null : seat.word,
      }));
    } else {
      this.phase = "vote_reveal";
      this.winReason = null;
    }
    this.bumpRevision();
  }

  nextRound(): void {
    this.assertNotPaused("undercover_next_round");
    this.assertPhase("vote_reveal", "undercover_next_round");
    this.beginRound();
  }

  playAgain(): void {
    if (this.phase !== "game_over") {
      throw new UndercoverRuleError(
        "undercover_play_again",
        "ERR_UNDERCOVER_INVALID_PHASE",
        "只有终局后可以再来一局",
      );
    }
    this.paused = false;
    this.phase = "lobby";
    this.resetMatchFields();
    this.rebuildSeats(this.rules.playerCount);
    this.bumpRevision();
  }

  abortToLobby(): void {
    if (this.phase === "idle") {
      throw new UndercoverRuleError(
        "undercover_abort",
        "ERR_UNDERCOVER_INVALID_PHASE",
        "当前没有进行中的对局",
      );
    }
    this.paused = false;
    this.phase = "lobby";
    this.resetMatchFields();
    this.rebuildSeats(this.rules.playerCount);
    this.bumpRevision();
  }

  exitToIdle(): void {
    this.paused = false;
    this.phase = "idle";
    this.resetMatchFields();
    this.seats = [];
    this.round = 0;
    this.bumpRevision();
  }

  setPaused(paused: boolean): boolean {
    if (this.paused === paused) return false;
    this.paused = paused;
    if (this.phase === "speaking") {
      this.lastTickAtMs = paused ? null : this.now();
    }
    this.bumpRevision();
    return true;
  }

  tick(nowMs: number): SpeakingTickResult {
    if (this.phase !== "speaking" || this.currentSpeakerSeat === null) {
      return { remainingMs: 0, expired: false };
    }
    if (this.paused) {
      return { remainingMs: this.speechRemainingMs, expired: false };
    }
    const last = this.lastTickAtMs;
    this.lastTickAtMs = nowMs;
    if (last === null) return { remainingMs: this.speechRemainingMs, expired: false };
    const elapsed = Math.max(0, nowMs - last);
    this.speechRemainingMs = Math.max(0, this.speechRemainingMs - elapsed);
    if (this.speechRemainingMs === 0) {
      if (this.speechExpiryAnnounced) return { remainingMs: 0, expired: false };
      this.speechExpiryAnnounced = true;
      this.bumpRevision();
      return { remainingMs: 0, expired: true };
    }
    this.bumpRevision();
    return { remainingMs: this.speechRemainingMs, expired: false };
  }

  projectPublicState(extras: UndercoverPublicExtras = {}): UndercoverPublicState {
    const lan = extras.lan ?? DEFAULT_LAN;
    const claimed = new Set(lan.claimedSeats);
    return {
      revision: this.revision,
      phase: this.phase,
      rules: { ...this.rules },
      round: this.round,
      seats: this.seats.map(seat => ({
        seat: seat.seat,
        nickname: seat.nickname,
        alive: seat.alive,
        lanClaimed: claimed.has(seat.seat),
        dealtConfirmed: seat.dealtConfirmed,
        revealedRole: this.phase === "game_over" ? seat.role : seat.revealedRole,
      })),
      dealingSeat: this.dealingSeat,
      dealingReveal: this.dealingReveal,
      currentSpeakerSeat: this.currentSpeakerSeat,
      speakingOrder: [...this.speakingOrder],
      speechRemainingMs: this.phase === "speaking" ? this.speechRemainingMs : 0,
      votesCast: this.votesCastCount(),
      hostVoteTally: this.phase === "voting" && this.rules.surfaceMode === "on_device"
        ? Object.fromEntries([...this.hostVotes.entries()].sort(([a], [b]) => a - b))
        : {},
      voteTally: this.voteTally,
      lastEliminated: this.lastEliminated,
      winner: this.winner,
      winReason: this.winReason,
      roundSummaries: this.roundSummaries.map(summary => ({
        ...summary,
        tally: summary.tally.map(item => ({ ...item })),
      })),
      revealedSeats: this.phase === "game_over" ? this.revealedSeats : null,
      lan: {
        ...lan,
        claimedSeats: [...lan.claimedSeats].sort((a, b) => a - b),
        readySeats: [...lan.readySeats].sort((a, b) => a - b),
      },
      hostPaused: extras.hostPaused ?? this.paused,
      voiceStatus: extras.voiceStatus ?? DEFAULT_VOICE,
      lastHostSpeech: extras.lastHostSpeech ?? "",
      stageInputId: null,
    };
  }

  getPrivateSeatView(seat: number): UndercoverPrivateSeatView {
    const target = this.requireSeat(seat, "undercover_private_view");
    return {
      seat: target.seat,
      nickname: target.nickname,
      word: this.phase === "dealing" ? target.word : null,
      blank: target.role === "blank",
      dealtConfirmed: target.dealtConfirmed,
      alive: target.alive,
      phase: this.phase,
    };
  }

  getSeatRole(seat: number): UndercoverRole | null {
    return this.seats.find(item => item.seat === seat)?.role ?? null;
  }

  /** 返回扫码玩家已经提交的投票目标；undefined 表示尚未投票，null 表示弃票。 */
  getLanVoteTarget(seat: number): number | null | undefined {
    return this.ballots.get(seat);
  }

  /** 离开舞台、退后台或暂停时立即收起按住查看的词，避免私密信息留在屏幕上。 */
  concealPrivateControls(): void {
    if (this.dealingReveal === null) return;
    this.dealingReveal = null;
    this.bumpRevision();
  }

  setNickname(seat: number, nickname: string): void {
    // 终局仍允许新玩家扫码入场并为下一局留下昵称；其他进行中阶段拒绝改写。
    if (this.phase !== "lobby" && this.phase !== "game_over") {
      throw new UndercoverRuleError(
        "undercover_nickname",
        "ERR_UNDERCOVER_INVALID_PHASE",
        "只有大厅或终局阶段可以修改昵称",
      );
    }
    const target = this.requireSeat(seat, "undercover_nickname");
    const clean = nickname.trim();
    if (clean.length === 0 || clean.length > 16) {
      throw new UndercoverRuleError(
        "undercover_nickname",
        "ERR_UNDERCOVER_INVALID_RULES",
        "昵称长度必须在 1–16 个字符之间",
      );
    }
    target.nickname = clean;
    this.bumpRevision();
  }

  private assignRolesAndWords(selection: UndercoverWordSelection): void {
    const seatNumbers = this.seats.map(seat => seat.seat);
    const shuffled = shuffleSeats(seatNumbers, this.randomInt);
    const campCount = this.rules.undercoverCount + this.rules.blankCount;
    const selected = shuffled.slice(0, campCount);
    const undercoverSeats = selected.slice(0, this.rules.undercoverCount);
    const blankSeats = selected.slice(this.rules.undercoverCount);
    for (const seat of this.seats) {
      if (undercoverSeats.includes(seat.seat)) {
        seat.role = "undercover";
        seat.word = selection.undercoverWord;
      } else if (blankSeats.includes(seat.seat)) {
        seat.role = "blank";
        seat.word = null;
      } else {
        seat.role = "civilian";
        seat.word = selection.civilianWord;
      }
      seat.alive = true;
      seat.dealtConfirmed = false;
      seat.revealedRole = null;
    }
  }

  private beginRound(): void {
    this.round += 1;
    const aliveSeats = this.seats.filter(seat => seat.alive).map(seat => seat.seat);
    if (aliveSeats.length === 0) {
      throw new UndercoverRuleError(
        "undercover_round",
        "ERR_UNDERCOVER_INVALID_SEAT",
        "没有存活玩家，无法开始新一轮",
      );
    }
    const startSeat = this.round === 1 || this.roundStartSeat === null
      ? aliveSeats[this.randomInt(aliveSeats.length)]!
      : nextAliveSeat(aliveSeats, this.roundStartSeat);
    this.roundStartSeat = startSeat;
    this.speakingOrder = clockwiseOrder(aliveSeats, startSeat);
    this.currentSpeakerSeat = null;
    this.speechRemainingMs = 0;
    this.lastTickAtMs = null;
    this.speechExpiryAnnounced = false;
    this.hostVotes.clear();
    this.ballots.clear();
    this.voteTally = null;
    this.lastEliminated = null;
    this.winner = null;
    this.winReason = null;
    this.phase = "round_intro";
    this.bumpRevision();
  }

  private enterVoting(): void {
    this.phase = "voting";
    this.currentSpeakerSeat = null;
    this.speechRemainingMs = 0;
    this.lastTickAtMs = null;
    this.hostVotes.clear();
    this.ballots.clear();
    this.voteTally = null;
    this.lastEliminated = null;
    this.bumpRevision();
  }

  private computeTallies(lanMode: boolean): readonly { seat: number; votes: number }[] {
    const counts = new Map<number, number>();
    for (const seat of this.seats.filter(item => item.alive)) counts.set(seat.seat, 0);
    if (lanMode) {
      for (const [voter, target] of this.ballots.entries()) {
        if (!this.seats.find(seat => seat.seat === voter)?.alive) continue;
        if (target === null || !counts.has(target)) continue;
        counts.set(target, counts.get(target)! + 1);
      }
    } else {
      for (const [target, votes] of this.hostVotes.entries()) {
        if (!counts.has(target)) continue;
        counts.set(target, votes);
      }
    }
    return [...counts.entries()]
      .map(([seat, votes]) => ({ seat, votes }))
      .sort((a, b) => b.votes - a.votes || a.seat - b.seat);
  }

  private evaluateWinner(): UndercoverWinner | null {
    const alive = this.seats.filter(seat => seat.alive);
    const aliveUndercover = alive.filter(seat => seat.role === "undercover").length;
    const aliveBlank = alive.filter(seat => seat.role === "blank").length;
    const aliveCivilians = alive.length - aliveUndercover - aliveBlank;
    const aliveCamp = aliveUndercover + aliveBlank;
    if (aliveCamp === 0) return "civilians";
    if (aliveCamp >= aliveCivilians) return "undercover";
    return null;
  }

  private votesCastCount(): number {
    if (this.rules.surfaceMode === "lan_companion") return this.ballots.size;
    // 本机模式记录的是主持人点按的票数，不按「已提交人数」解释；UI 也不展示未提交人数。
    let total = 0;
    for (const votes of this.hostVotes.values()) total += votes;
    return total;
  }

  private votesCastChanged(): void {
    this.bumpRevision();
  }

  private resetSpeechClock(): void {
    this.speechRemainingMs = this.rules.speechSeconds * 1000;
    this.lastTickAtMs = this.now();
    this.speechExpiryAnnounced = false;
  }

  private allDealsConfirmed(): boolean {
    return this.seats.every(seat => seat.dealtConfirmed);
  }

  private nextUnconfirmedSeat(afterSeat: number): number | null {
    const ordered = this.seats
      .filter(seat => !seat.dealtConfirmed)
      .map(seat => seat.seat)
      .sort((a, b) => a - b);
    return ordered.find(seat => seat > afterSeat) ?? ordered[0] ?? null;
  }

  private rebuildSeats(playerCount: number): void {
    const existing = new Map(this.seats.map(seat => [seat.seat, seat.nickname]));
    this.seats = Array.from({ length: playerCount }, (_, index) => {
      const seat = index + 1;
      return {
        seat,
        nickname: existing.get(seat) ?? `玩家${seat}`,
        alive: true,
        dealtConfirmed: false,
        role: null,
        word: null,
        revealedRole: null,
      };
    });
  }

  private resetMatchFields(): void {
    this.round = 0;
    this.dealingSeat = null;
    this.dealingReveal = null;
    this.currentSpeakerSeat = null;
    this.speakingOrder = [];
    this.speechRemainingMs = 0;
    this.lastTickAtMs = null;
    this.speechExpiryAnnounced = false;
    this.roundStartSeat = null;
    this.hostVotes.clear();
    this.ballots.clear();
    this.voteTally = null;
    this.lastEliminated = null;
    this.winner = null;
    this.winReason = null;
    this.roundSummaries = [];
    this.revealedSeats = null;
    for (const seat of this.seats) {
      seat.alive = true;
      seat.dealtConfirmed = false;
      seat.role = null;
      seat.word = null;
      seat.revealedRole = null;
    }
  }

  private assertNotPaused(stage: string): void {
    if (this.paused) {
      throw new UndercoverRuleError(
        stage,
        "ERR_UNDERCOVER_PAUSED",
        "主持人已暂停对局，继续后才能操作",
      );
    }
  }

  private assertPhaseFails(stage: string): void {
    throw new UndercoverRuleError(
      stage,
      "ERR_UNDERCOVER_INVALID_PHASE",
      `当前阶段 ${this.phase} 不支持该操作`,
    );
  }

  private assertPhase(expected: UndercoverPhase, stage: string): void {
    if (this.phase !== expected) this.assertPhaseFails(stage);
  }

  private assertHostVoting(stage: string): void {
    if (this.rules.surfaceMode !== "on_device") {
      throw new UndercoverRuleError(
        stage,
        "ERR_UNDERCOVER_INVALID_PHASE",
        "扫码模式由玩家在手机上投票，主持人只能查看进度",
      );
    }
  }

  private requireSeat(seat: number, stage: string): InternalSeatState {
    const target = this.seats.find(item => item.seat === seat);
    if (!target) {
      throw new UndercoverRuleError(
        stage,
        "ERR_UNDERCOVER_INVALID_SEAT",
        `座位号 ${String(seat)} 超出有效范围 1..${this.seats.length}`,
      );
    }
    return target;
  }

  private requireLivingSeat(seat: number, stage: string): InternalSeatState {
    const target = this.requireSeat(seat, stage);
    if (!target.alive) {
      throw new UndercoverRuleError(
        stage,
        "ERR_UNDERCOVER_INVALID_SEAT",
        `${seat} 号已经出局，不能参与投票`,
      );
    }
    return target;
  }

  private bumpRevision(): void {
    this.revision += 1;
  }
}

function clockwiseOrder(aliveSeats: readonly number[], startSeat: number): number[] {
  const index = aliveSeats.indexOf(startSeat);
  if (index < 0) return [...aliveSeats];
  return [...aliveSeats.slice(index), ...aliveSeats.slice(0, index)];
}

function nextAliveSeat(aliveSeats: readonly number[], fromSeat: number): number {
  return aliveSeats.find(seat => seat > fromSeat) ?? aliveSeats[0]!;
}

export {
  DEFAULT_UNDERCOVER_RULES,
  validateUndercoverRules,
};
