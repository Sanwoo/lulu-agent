import type { AppLocale } from "../i18n/messages";
import type { LocalizedText } from "../plugin-api/index";

export const UNDERCOVER_PLUGIN_ID = "undercover" as const;
export const UNDERCOVER_MAX_UNDERCOVER_COUNT = 3;

export type UndercoverPhase =
  | "idle"
  | "lobby"
  | "dealing"
  | "round_intro"
  | "speaking"
  | "voting"
  | "vote_reveal"
  | "game_over";

export type UndercoverRole = "civilian" | "undercover" | "blank";
export type UndercoverSurfaceMode = "on_device" | "lan_companion";
export type UndercoverWinner = "civilians" | "undercover";
export type UndercoverWordLocale = AppLocale;

export type UndercoverWinReason =
  | "all_undercover_camp_eliminated"
  | "undercover_parity"
  | null;

export interface UndercoverRulesConfig {
  readonly playerCount: number;
  readonly undercoverCount: number;
  readonly blankCount: number;
  readonly speechSeconds: number;
  readonly surfaceMode: UndercoverSurfaceMode;
  readonly wordLocale: UndercoverWordLocale;
}

export interface UndercoverSeatPublicView {
  readonly seat: number;
  readonly nickname: string;
  readonly alive: boolean;
  readonly lanClaimed: boolean;
  readonly dealtConfirmed: boolean;
  /** 仅出局后或 game_over 公开；出局只公开角色，不公开词。 */
  readonly revealedRole: UndercoverRole | null;
}

export interface UndercoverRoundSummary {
  readonly round: number;
  readonly startSeat: number;
  readonly eliminatedSeat: number | null;
  readonly eliminatedRole: UndercoverRole | null;
  readonly tied: boolean;
  readonly tally: readonly { readonly seat: number; readonly votes: number }[];
}

export interface UndercoverRevealedSeat {
  readonly seat: number;
  readonly role: UndercoverRole;
  readonly word: string | null;
}

export interface UndercoverLanStatus {
  readonly active: boolean;
  readonly baseUrl: string | null;
  readonly lanIpv4: string | null;
  readonly port: number | null;
  readonly claimedSeats: readonly number[];
  readonly readySeats: readonly number[];
  readonly error: string | null;
}

export interface UndercoverVoiceStatus {
  readonly speaking: boolean;
  readonly mutedByHost: boolean;
  readonly lastSpokenText: string | null;
  readonly lastInterruptedReason: string | null;
  readonly degradedToSubtitles: boolean;
}

export interface UndercoverDealingReveal {
  readonly seat: number;
  /** null 表示白板。仅本机模式按住时出现。 */
  readonly word: string | null;
}

export interface UndercoverLastEliminated {
  readonly seat: number;
  readonly role: UndercoverRole;
}

export interface UndercoverPublicState {
  readonly revision: number;
  readonly phase: UndercoverPhase;
  readonly rules: UndercoverRulesConfig;
  readonly round: number;
  readonly seats: readonly UndercoverSeatPublicView[];
  readonly dealingSeat: number | null;
  readonly dealingReveal: UndercoverDealingReveal | null;
  readonly currentSpeakerSeat: number | null;
  readonly speakingOrder: readonly number[];
  readonly speechRemainingMs: number;
  readonly votesCast: number;
  readonly hostVoteTally: Readonly<Record<number, number>>;
  readonly voteTally: readonly { readonly seat: number; readonly votes: number }[] | null;
  readonly lastEliminated: UndercoverLastEliminated | null;
  readonly winner: UndercoverWinner | null;
  readonly winReason: UndercoverWinReason;
  readonly roundSummaries: readonly UndercoverRoundSummary[];
  readonly revealedSeats: readonly UndercoverRevealedSeat[] | null;
  readonly lan: UndercoverLanStatus;
  readonly hostPaused: boolean;
  readonly voiceStatus: UndercoverVoiceStatus;
  readonly lastHostSpeech: string;
  readonly stageInputId: string | null;
}

export interface UndercoverPrivateSeatView {
  readonly seat: number;
  readonly nickname: string;
  readonly word: string | null;
  readonly blank: boolean;
  readonly dealtConfirmed: boolean;
  readonly alive: boolean;
  readonly phase: UndercoverPhase;
}

export type UndercoverCommand =
  | { readonly type: "open_lobby" }
  | { readonly type: "update_rules"; readonly patch: Partial<UndercoverRulesConfig> }
  | { readonly type: "start_match" }
  | { readonly type: "set_seat_nickname"; readonly seat: number; readonly nickname: string }
  | { readonly type: "set_deal_reveal"; readonly seat: number; readonly unlocked: boolean; readonly stageInputId: string }
  | { readonly type: "confirm_deal"; readonly seat: number; readonly stageInputId: string }
  | { readonly type: "finish_dealing"; readonly stageInputId: string }
  | { readonly type: "start_speaking" }
  | { readonly type: "next_speaker" }
  | { readonly type: "start_voting" }
  | { readonly type: "add_host_vote"; readonly targetSeat: number }
  | { readonly type: "remove_host_vote"; readonly targetSeat: number }
  | { readonly type: "close_voting" }
  | { readonly type: "next_round" }
  | { readonly type: "play_again" }
  | { readonly type: "abort_match_to_lobby" }
  | { readonly type: "exit_to_idle" }
  | { readonly type: "set_paused"; readonly paused: boolean }
  | { readonly type: "set_host_voice_muted"; readonly muted: boolean }
  | { readonly type: "replay_last_speech" }
  | { readonly type: "release_lan_seat"; readonly seat: number }
  | { readonly type: "resume_stage" };

export const UNDERCOVER_ROLE_LABELS: Readonly<Record<UndercoverRole, LocalizedText>> = {
  civilian: { "zh-CN": "平民", "en-US": "Civilian" },
  undercover: { "zh-CN": "卧底", "en-US": "Undercover" },
  blank: { "zh-CN": "白板", "en-US": "Blank" },
};

export const UNDERCOVER_PHASE_LABELS: Readonly<Record<UndercoverPhase, LocalizedText>> = {
  idle: { "zh-CN": "待机", "en-US": "Standby" },
  lobby: { "zh-CN": "大厅", "en-US": "Lobby" },
  dealing: { "zh-CN": "发词", "en-US": "Dealing" },
  round_intro: { "zh-CN": "轮次开始", "en-US": "Round intro" },
  speaking: { "zh-CN": "发言", "en-US": "Speaking" },
  voting: { "zh-CN": "投票", "en-US": "Voting" },
  vote_reveal: { "zh-CN": "揭晓", "en-US": "Reveal" },
  game_over: { "zh-CN": "终局", "en-US": "Game over" },
};

export const UNDERCOVER_WINNER_LABELS: Readonly<Record<UndercoverWinner, LocalizedText>> = {
  civilians: { "zh-CN": "平民阵营获胜", "en-US": "Civilians win" },
  undercover: { "zh-CN": "卧底阵营获胜", "en-US": "Undercover camp wins" },
};

export function isUndercoverCampRole(role: UndercoverRole): boolean {
  return role === "undercover" || role === "blank";
}
