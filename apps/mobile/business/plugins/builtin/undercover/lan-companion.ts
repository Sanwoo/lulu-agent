import { ignoreNativeCleanup } from "../../../capabilities/best-effort.js";
import type { LanHttpRequest, LanHttpResponse } from "../../core/contracts.js";
import {
  UNDERCOVER_ROLE_LABELS,
  type UndercoverPrivateSeatView,
  type UndercoverPublicState,
} from "../../../../shared/plugin-public/undercover.js";
import { UndercoverRuleError, type UndercoverEngine } from "./engine.js";
import { createBareStageError } from "../../../../shared/stage-error.js";
import { randomTokenHex } from "./setup.js";

export type UndercoverCompanionActionPayload =
  | { readonly action: "ready" }
  | { readonly action: "vote"; readonly targetSeat: number | null };

export interface UndercoverLanCompanionOptions {
  readonly engine: UndercoverEngine;
  /** 暂停状态在串行执行处决定是否接受动作，副屏读取同一来源。 */
  readonly isPaused: () => boolean;
  readonly onClaimsChanged: () => void;
  readonly onAuthenticatedAction: (
    seat: number,
    payload: UndercoverCompanionActionPayload,
  ) => Promise<void> | void;
}

function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function jsonResponse(status: number, payload: unknown): LanHttpResponse {
  return {
    status,
    contentType: "application/json; charset=utf-8",
    cacheControl: "no-store",
    body: JSON.stringify(payload),
  };
}

export class UndercoverLanCompanion {
  // token 与座位一一绑定，是副屏读取私密词与提交准备/投票的唯一凭据。
  private readonly seatTokens = new Map<number, string>();
  private revision = 1;
  private waiters: Array<(revision: number) => void> = [];

  constructor(private readonly options: UndercoverLanCompanionOptions) {}

  claimedSeats(): number[] {
    const maxSeat = this.options.engine.getPlayerCount();
    return Array.from(this.seatTokens.keys())
      .filter(seat => seat >= 1 && seat <= maxSeat)
      .sort((a, b) => a - b);
  }

  readySeats(): number[] {
    return this.options.engine
      .projectPublicState()
      .seats.filter(seat => seat.dealtConfirmed)
      .map(seat => seat.seat);
  }

  pruneOutOfRangeClaims(maxSeat: number): void {
    let changed = false;
    for (const seat of Array.from(this.seatTokens.keys())) {
      if (seat < 1 || seat > maxSeat) {
        this.seatTokens.delete(seat);
        changed = true;
      }
    }
    if (changed) this.options.onClaimsChanged();
  }

  clearAllClaims(): void {
    if (this.seatTokens.size === 0) return;
    this.seatTokens.clear();
    this.options.onClaimsChanged();
  }

  releaseSeatToken(seat: number): boolean {
    const maxSeat = this.options.engine.getPlayerCount();
    if (!Number.isInteger(seat) || seat < 1 || seat > maxSeat) {
      throw new UndercoverRuleError(
        "release_lan_seat",
        "ERR_UNDERCOVER_INVALID_SEAT",
        `座位号 ${String(seat)} 超出有效范围 1..${maxSeat}`,
      );
    }
    const removed = this.seatTokens.delete(seat);
    if (removed) this.options.onClaimsChanged();
    return removed;
  }

  /** 由插件在每次公开状态同步后调用，唤醒正在等待新 revision 的副屏长轮询。 */
  noteRevision(revision: number): void {
    this.revision = revision;
    const waiters = this.waiters;
    this.waiters = [];
    for (const resolve of waiters) resolve(revision);
  }

  async handleHttpRequest(req: LanHttpRequest): Promise<LanHttpResponse> {
    try {
      if (req.method === "GET" && (req.path === "/" || req.path === "/index.html")) {
        return {
          status: 200,
          contentType: "text/html; charset=utf-8",
          cacheControl: "no-store",
          body: renderCompanionMobileHtml(),
        };
      }

      if (req.method === "GET" && req.path === "/api/lobby") {
        const claimed = new Set(this.claimedSeats());
        const state = this.options.engine.projectPublicState();
        return jsonResponse(200, {
          ok: true,
          revision: state.revision,
          phase: state.phase,
          playerCount: state.rules.playerCount,
          seats: state.seats.map(seat => ({
            seat: seat.seat,
            nickname: seat.nickname,
            claimed: claimed.has(seat.seat),
            alive: seat.alive,
          })),
        });
      }

      if (req.method === "POST" && req.path === "/api/claim") {
        const body = parseJsonObject(req.bodyText, "lan_claim");
        const seat = Number(body.seat);
        const count = this.options.engine.getPlayerCount();
        if (!Number.isInteger(seat) || seat < 1 || seat > count) {
          return jsonResponse(400, {
            ok: false,
            stage: "lan_claim",
            code: "ERR_LAN_INVALID_SEAT",
            reason: `座位号必须在 1..${count} 之间`,
          });
        }

        const providedToken = typeof body.token === "string" ? body.token.trim() : "";
        const existingToken = this.seatTokens.get(seat);
        const phase = this.options.engine.getPhase();
        // 已认领座位必须携带原 token；丢失 token 不能通过重新认领抢占同一座位。
        if (existingToken && (!providedToken || !constantTimeEquals(existingToken, providedToken))) {
          return jsonResponse(403, {
            ok: false,
            stage: "lan_claim",
            code: "ERR_LAN_SEAT_ALREADY_CLAIMED",
            reason: `${seat} 号座位已被其他设备认领`,
          });
        }
        // 对局开始后只允许原设备凭 token 重连，不能新增占座。
        if (!existingToken && phase !== "lobby" && phase !== "game_over") {
          return jsonResponse(400, {
            ok: false,
            stage: "lan_claim",
            code: "ERR_UNDERCOVER_INVALID_PHASE",
            reason: `当前阶段 ${phase} 无法新认领座位，请在大厅扫码入场`,
          });
        }

        // 先校验并落昵称，再提交 token；昵称非法时不能留下一个拿不到 token 的幽灵占座。
        if (typeof body.nickname === "string" && body.nickname.trim().length > 0) {
          this.options.engine.setNickname(seat, body.nickname);
        }
        const token = existingToken ?? randomTokenHex(16);
        // 首次认领才生成新 token；重复认领必须沿用已验证的原 token。
        this.seatTokens.set(seat, token);
        this.options.onClaimsChanged();

        return jsonResponse(200, {
          ok: true,
          seat,
          seatToken: token,
          view: this.seatPayload(seat),
        });
      }

      if (req.method === "POST" && req.path === "/api/state") {
        // 座位 token 放在 POST body，避免出现在 URL/查询串与任何请求行日志。
        const body = parseJsonObject(req.bodyText, "lan_state");
        const seat = Number(body.seat);
        const token = typeof body.token === "string" ? body.token : "";
        const authCheck = this.verifySeatToken(seat, token, "lan_state");
        if (authCheck) return authCheck;
        return jsonResponse(200, { ok: true, view: this.seatPayload(seat) });
      }

      if (req.method === "POST" && req.path === "/api/word") {
        const body = parseJsonObject(req.bodyText, "lan_word");
        const seat = Number(body.seat);
        const token = typeof body.token === "string" ? body.token : "";
        const authCheck = this.verifySeatToken(seat, token, "lan_word");
        if (authCheck) return authCheck;
        const view = this.seatPayload(seat);
        return jsonResponse(200, {
          ok: true,
          seat,
          word: view.word,
          blank: view.blank,
          phase: view.phase,
        });
      }

      if (req.method === "POST" && req.path === "/api/ready") {
        const body = parseJsonObject(req.bodyText, "lan_ready");
        const seat = Number(body.seat);
        const token = typeof body.token === "string" ? body.token : "";
        const authCheck = this.verifySeatToken(seat, token, "lan_ready");
        if (authCheck) return authCheck;
        // 路由层只完成格式解析；幂等、暂停与阶段合法性统一交给引擎，避免两套语义。
        await this.options.onAuthenticatedAction(seat, { action: "ready" });
        return jsonResponse(200, { ok: true, view: this.seatPayload(seat) });
      }

      if (req.method === "POST" && req.path === "/api/vote") {
        const body = parseJsonObject(req.bodyText, "lan_vote");
        const seat = Number(body.seat);
        const token = typeof body.token === "string" ? body.token : "";
        const authCheck = this.verifySeatToken(seat, token, "lan_vote");
        if (authCheck) return authCheck;
        const targetSeat = toNullableSeat(body.targetSeat);
        await this.options.onAuthenticatedAction(seat, { action: "vote", targetSeat });
        return jsonResponse(200, { ok: true, view: this.seatPayload(seat) });
      }

      if (req.method === "POST" && req.path === "/api/wait") {
        const body = parseJsonObject(req.bodyText, "lan_wait");
        const seat = Number(body.seat);
        const token = typeof body.token === "string" ? body.token : "";
        const authCheck = this.verifySeatToken(seat, token, "lan_wait");
        if (authCheck) return authCheck;
        const since = Number(body.sinceRev);
        const timeoutRaw = Number(body.timeoutMs);
        // 玩家页走原生长轮询；这个 JS 兜底必须小于宿主 10s 桥接超时，避免空转周期返回 504。
        const timeoutMs = Number.isFinite(timeoutRaw) ? Math.max(0, Math.min(8_000, timeoutRaw)) : 8_000;
        const revision = await this.waitForRevision(Number.isInteger(since) ? since : 0, timeoutMs);
        return jsonResponse(200, { ok: true, revision });
      }

      return jsonResponse(404, {
        ok: false,
        stage: "lan_router",
        code: "ERR_LAN_NOT_FOUND",
        reason: `未知副屏接口路径: ${req.method} ${req.path}`,
      });
    } catch (error) {
      // 业务拒绝保留引擎的 stage/code/reason；未知异常也带出原始 message，便于副屏定位。
      if (error instanceof UndercoverRuleError) {
        return jsonResponse(400, {
          ok: false,
          stage: error.stage,
          code: error.code,
          reason: error.reason,
        });
      }
      const stage = error && typeof error === "object" && "stage" in error
        ? String((error as { stage?: unknown }).stage)
        : "lan_companion";
      const code = error && typeof error === "object" && "code" in error
        ? String((error as { code?: unknown }).code)
        : "ERR_LAN_INTERNAL";
      const reason = error instanceof Error ? error.message : String(error);
      return jsonResponse(400, { ok: false, stage, code, reason });
    }
  }

  private seatPayload(seat: number): UndercoverPrivateSeatView & {
    readonly revision: number;
    readonly round: number;
    readonly hostPaused: boolean;
    readonly phaseLabel: string;
    readonly seats: UndercoverPublicState["seats"];
    readonly currentSpeakerSeat: number | null;
    readonly voteSubmitted: boolean;
    readonly voteTarget: number | null;
    readonly lastEliminated: UndercoverPublicState["lastEliminated"];
    readonly winner: UndercoverPublicState["winner"];
    readonly voteTally: UndercoverPublicState["voteTally"];
  } {
    const publicState = this.options.engine.projectPublicState({ hostPaused: this.options.isPaused() });
    const privateView = this.options.engine.getPrivateSeatView(seat);
    const voteTarget = this.options.engine.getLanVoteTarget(seat);
    return {
      ...privateView,
      revision: publicState.revision,
      round: publicState.round,
      hostPaused: publicState.hostPaused,
      phaseLabel: phaseLabel(publicState.phase),
      seats: publicState.seats,
      currentSpeakerSeat: publicState.currentSpeakerSeat,
      voteSubmitted: voteTarget !== undefined,
      voteTarget: voteTarget ?? null,
      lastEliminated: publicState.lastEliminated,
      winner: publicState.winner,
      voteTally: publicState.voteTally,
    };
  }

  private waitForRevision(since: number, timeoutMs: number): Promise<number> {
    if (this.revision > since) return Promise.resolve(this.revision);
    if (timeoutMs <= 0) return Promise.resolve(this.revision);
    return new Promise<number>(resolve => {
      let settled = false;
      const finish = (revision: number) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.waiters = this.waiters.filter(item => item !== finish);
        resolve(revision);
      };
      const timer = setTimeout(() => finish(this.revision), timeoutMs);
      this.waiters.push(finish);
    });
  }

  private verifySeatToken(
    seat: number,
    token: string,
    stage: string,
  ): LanHttpResponse | null {
    const count = this.options.engine.getPlayerCount();
    if (!Number.isInteger(seat) || seat < 1 || seat > count) {
      return jsonResponse(400, {
        ok: false,
        stage,
        code: "ERR_LAN_INVALID_SEAT",
        reason: `无效的座位号 ${String(seat)}`,
      });
    }
    const expected = this.seatTokens.get(seat);
    // 即使后续逻辑不敏感，也使用常量时间比较，避免按响应时间猜测座位 token。
    if (!expected || !token || !constantTimeEquals(expected, token)) {
      return jsonResponse(401, {
        ok: false,
        stage,
        code: "ERR_LAN_UNAUTHORIZED_TOKEN",
        reason: "座位专属防窥令牌校验失败，请重新认领座位",
      });
    }
    return null;
  }
}

function phaseLabel(phase: UndercoverPublicState["phase"]): string {
  const labels: Record<UndercoverPublicState["phase"], string> = {
    idle: "待机",
    lobby: "大厅",
    dealing: "发词",
    round_intro: "轮次开始",
    speaking: "发言",
    voting: "投票",
    vote_reveal: "揭晓",
    game_over: "终局",
  };
  return labels[phase];
}

function parseJsonObject(rawText: string, stage: string): Record<string, unknown> {
  if (!rawText || rawText.trim().length === 0) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (cause) {
    throw createBareStageError({ stage, code: "ERR_LAN_INVALID_JSON", reason: "请求 JSON 格式非法" }, { cause });
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw createBareStageError({ stage, code: "ERR_LAN_JSON_NOT_OBJECT", reason: "请求体必须为 JSON 对象" });
  }
  return parsed as Record<string, unknown>;
}

function toNullableSeat(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const num = Number(raw);
  if (!Number.isInteger(num)) {
    throw new UndercoverRuleError(
      "lan_vote_parse",
      "ERR_LAN_INVALID_TARGET_SEAT",
      `目标座位参数非法: ${String(raw)}`,
    );
  }
  return num;
}

export function renderCompanionMobileHtml(): string {
  const roleLabels = JSON.stringify(UNDERCOVER_ROLE_LABELS);
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no" />
<title>LULU 谁是卧底</title>
<style>
  :root {
    --bg: #0b0d12;
    --card: #151923;
    --border: rgba(255,255,255,0.1);
    --fg: #f3f5f9;
    --muted: #8b93a7;
    --accent: #f59e0b;
    --accent-fg: #111318;
    --danger: #ef4444;
    --ok: #10b981;
  }
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; user-select: none; }
  body { margin: 0; padding: 16px; background: var(--bg); color: var(--fg); font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; min-height: 100vh; }
  .wrap { max-width: 440px; margin: 0 auto; display: flex; flex-direction: column; gap: 14px; }
  .card { background: var(--card); border: 1px solid var(--border); border-radius: 16px; padding: 16px; }
  .row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .badge { font-size: 12px; padding: 4px 10px; border-radius: 999px; background: rgba(245,158,11,0.16); color: var(--accent); }
  h1 { font-size: 18px; margin: 0 0 6px; font-weight: 600; }
  p { color: var(--muted); font-size: 14px; line-height: 1.5; margin: 6px 0; }
  button { font: inherit; border-radius: 12px; border: 1px solid var(--border); background: #1e2431; color: var(--fg); padding: 12px; }
  button.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-fg); font-weight: 600; }
  button.danger { background: transparent; border-color: var(--danger); color: var(--danger); }
  button:disabled { opacity: 0.4; }
  input { font: inherit; width: 100%; padding: 12px; border-radius: 12px; border: 1px solid var(--border); background: #0f131c; color: var(--fg); margin-bottom: 10px; }
  .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
  .grid button { padding: 14px 8px; }
  .grid button.selected { border-color: var(--accent); background: rgba(245,158,11,0.18); }
  .shield { border: 1px dashed rgba(245,158,11,0.5); border-radius: 14px; padding: 18px; text-align: center; margin: 10px 0; background: #10141d; }
  .role-title { font-size: 22px; font-weight: 700; color: var(--fg); margin: 6px 0; }
  .toast { color: var(--danger); font-size: 13px; }
  .pause-banner { margin-top: 10px; padding: 10px 12px; border-radius: 12px; background: rgba(239,68,68,0.12); color: #fca5a5; font-size: 13px; }
  .footer { text-align: center; color: var(--muted); font-size: 12px; }
</style>
</head>
<body>
<div class="wrap" id="app"></div>
<script>
(() => {
  "use strict";
  const STORE_KEY = "lulu_undercover_seat_v1";
  const ROLE_LABELS = ${roleLabels};
  let session = null;
  let view = null;
  let lobby = null;
  let rev = 0;
  let errorMsg = "";
  let privateOpen = false;
  let draftTarget = null;

  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) || "null");
    if (saved && saved.seat && saved.token) session = saved;
  } catch (error) { ignoreNativeCleanup("undercover-lan", error); }

  function esc(val) {
    return String(val == null ? "" : val)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  async function api(path, opts) {
    const res = await fetch(path, opts);
    let data = null;
    try { data = await res.json(); } catch (error) { ignoreNativeCleanup("undercover-lan", error); }
    if (!res.ok || !data || !data.ok) {
      const err = new Error((data && data.reason) || ("HTTP " + res.status));
      err.status = res.status;
      err.code = data && data.code;
      throw err;
    }
    return data;
  }

  async function refresh() {
    let ok = false;
    try {
      if (session) {
        const res = await api("/api/state", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ seat: Number(session.seat), token: session.token })
        });
        view = res.view;
        rev = view.revision;
        errorMsg = "";
        if (view.phase !== "dealing") privateOpen = false;
      } else {
        const res = await api("/api/lobby");
        lobby = res;
        rev = res.revision;
        errorMsg = "";
      }
      ok = true;
    } catch (err) {
      if (err && err.status === 401) {
        session = null;
        view = null;
        privateOpen = false;
        try { localStorage.removeItem(STORE_KEY); } catch (error) { ignoreNativeCleanup("undercover-lan", error); }
        errorMsg = err.message || "座位凭证已失效，请重新认领";
        try { lobby = await api("/api/lobby"); rev = lobby.revision; } catch (error) { ignoreNativeCleanup("undercover-lan", error); }
      } else {
        errorMsg = "正在重连主持人设备…" + (err && err.message ? " (" + err.message + ")" : "");
      }
    }
    render();
    return ok;
  }

  async function claimSeat(seat) {
    const nickEl = document.getElementById("nick-input");
    const nickname = nickEl ? nickEl.value.trim() : "";
    try {
      const res = await api("/api/claim", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ seat: Number(seat), nickname })
      });
      session = { seat: res.seat, token: res.seatToken };
      try { localStorage.setItem(STORE_KEY, JSON.stringify(session)); } catch (error) { ignoreNativeCleanup("undercover-lan", error); }
      view = res.view;
      rev = view.revision;
      privateOpen = false;
      errorMsg = "";
      render();
    } catch (err) {
      errorMsg = err.message;
      render();
    }
  }

  async function send(path, payload) {
    if (!session) return;
    try {
      const res = await api(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(Object.assign({ seat: session.seat, token: session.token }, payload))
      });
      view = res.view;
      rev = view.revision;
      draftTarget = null;
      privateOpen = false;
      errorMsg = "";
      render();
    } catch (err) {
      errorMsg = err.message;
      render();
    }
  }

  function renderLobby() {
    const seats = (lobby && lobby.seats) || [];
    return '<div class="card">' +
      '<div class="row"><h1>LULU 谁是卧底</h1><span class="badge">扫码入场</span></div>' +
      '<p>输入你的称呼并点选座位。入座后词只会出现在这台手机上。</p>' +
      '<input id="nick-input" placeholder="输入昵称（可选）" maxlength="12" />' +
      '<div class="grid">' + seats.map(s =>
        '<button ' + (s.claimed ? 'disabled' : '') + ' data-claim="' + Number(s.seat) + '">' +
        Number(s.seat) + '号<br/><small>' + (s.claimed ? '已认领' : esc(s.nickname)) + '</small></button>'
      ).join('') + '</div>' +
      (errorMsg ? '<p class="toast">' + esc(errorMsg) + '</p>' : '') +
      '</div>';
  }

  function renderDealing(v) {
    const revealed = privateOpen
      ? '<div class="shield"><div class="role-title">' + esc(v.blank ? "白板（没有词）" : v.word) + '</div>' +
        '<p>松开立即隐藏，防止邻座偷看</p></div>'
      : '<div class="shield" id="reveal-shield"><strong>按住查看我的词</strong><p>松手立即隐藏</p></div>';
    const ready = v.dealtConfirmed
      ? '<p>已确认，等待其他玩家…</p>'
      : '<button class="primary" id="act-ready" style="width:100%">我已记住词</button>';
    return '<div class="card"><div class="row"><h1>查看你的词</h1><span class="badge">#' + Number(v.seat) + '</span></div>' +
      revealed + ready +
      (v.hostPaused ? '<div class="pause-banner">主持人已暂停，恢复后才能确认。</div>' : '') +
      (errorMsg ? '<p class="toast">' + esc(errorMsg) + '</p>' : '') + '</div>';
  }

  function renderVoting(v) {
    const alive = v.seats.filter(s => s.alive).map(s => s.seat);
    const submitted = v.voteSubmitted
      ? '<p>已提交：' + (v.voteTarget === null ? "弃票" : Number(v.voteTarget) + "号") + '，可重新选择来改票。</p>'
      : '<p>尚未提交，本轮结束前可以修改。</p>';
    const active = draftTarget !== null ? draftTarget : (v.voteSubmitted ? v.voteTarget : null);
    return '<div class="card"><div class="row"><h1>投票</h1><span class="badge">第' + Number(v.round) + '轮</span></div>' +
      submitted +
      '<div class="grid">' + alive.filter(seat => seat !== v.seat).map(seat =>
        '<button class="' + (active === seat ? 'selected' : '') + '" data-pick="' + Number(seat) + '">' + Number(seat) + '号</button>'
      ).join('') + '</div>' +
      '<div class="row" style="margin-top:10px">' +
        '<button id="act-abstain" style="flex:1">弃票</button>' +
        '<button class="primary" id="act-vote" style="flex:2" ' + (draftTarget === null ? 'disabled' : '') + '>提交这一票</button>' +
      '</div>' +
      (v.hostPaused ? '<div class="pause-banner">主持人已暂停，恢复后才能投票。</div>' : '') +
      (errorMsg ? '<p class="toast">' + esc(errorMsg) + '</p>' : '') + '</div>';
  }

  function renderOutcome(v) {
    if (v.phase === "game_over") {
      return '<div class="card"><h1>对局结束</h1><div class="shield"><div class="role-title">' +
        esc(v.winner === "civilians" ? "平民阵营获胜" : "卧底阵营获胜") + '</div></div>' +
        '<div>' + v.seats.map(s => '<p>#' + Number(s.seat) + ' ' + esc(s.nickname) + ' · ' +
          esc(s.revealedRole ? (ROLE_LABELS[s.revealedRole]["zh-CN"] || s.revealedRole) : "未公开") + '</p>').join('') +
        '</div></div>';
    }
    if (v.phase === "vote_reveal") {
      const result = v.lastEliminated
        ? '<p>#' + Number(v.lastEliminated.seat) + ' 出局，身份是 ' +
          esc(ROLE_LABELS[v.lastEliminated.role]["zh-CN"] || v.lastEliminated.role) + '</p>'
        : '<p>本轮平票，无人出局。</p>';
      return '<div class="card"><h1>本轮结果</h1>' + result + '</div>';
    }
    return "";
  }

  function renderSeat(v) {
    const paused = Boolean(v.hostPaused);
    const head = '<div class="card"><div class="row"><h1>#' + Number(v.seat) + ' ' + esc(v.nickname) + '</h1>' +
      '<span class="badge">第' + Number(v.round) + '轮 · ' + esc(v.phaseLabel) + '</span></div>' +
      (paused ? '<div class="pause-banner">主持人已暂停对局，恢复后才能提交。</div>' : '') +
      '<p>邻座可能看到本屏。词只在发词阶段按住显示，切后台会立即隐藏。</p></div>';
    let body = "";
    if (v.phase === "dealing") body = renderDealing(v);
    else if (v.phase === "voting") body = renderVoting(v);
    else if (v.phase === "round_intro" || v.phase === "speaking") {
      body = '<div class="card"><h1>' + (v.currentSpeakerSeat === v.seat ? "轮到你发言" : "聆听发言") + '</h1>' +
        '<p>' + (v.currentSpeakerSeat === null ? "等待主持人开始发言。" : "当前 " + Number(v.currentSpeakerSeat) + " 号正在发言。") + '</p></div>';
    }
    else if (v.phase === "vote_reveal" || v.phase === "game_over") body = renderOutcome(v);
    else body = '<div class="card"><p>等待主持人推进。</p></div>';
    return head + body;
  }

  function render() {
    const root = document.getElementById("app");
    if (!view) {
      root.innerHTML = renderLobby() + '<p class="footer">LULU 谁是卧底 · 主持人设备需与本机同一局域网</p>';
      root.querySelectorAll("[data-claim]").forEach(btn => {
        btn.onclick = () => claimSeat(Number(btn.getAttribute("data-claim")));
      });
      return;
    }
    root.innerHTML = renderSeat(view) + '<p class="footer">LULU 谁是卧底 · 第' + Number(view.revision) + '版状态</p>';
    const shield = document.getElementById("reveal-shield");
    if (shield) {
      shield.onpointerdown = () => { privateOpen = true; render(); };
      shield.onpointerup = shield.onpointercancel = shield.onpointerleave = () => {
        if (privateOpen) { privateOpen = false; render(); }
      };
    }
    root.querySelectorAll("[data-pick]").forEach(btn => {
      btn.onclick = () => { draftTarget = Number(btn.getAttribute("data-pick")); render(); };
    });
    const bind = (id, fn) => { const el = document.getElementById(id); if (el) el.onclick = fn; };
    bind("act-ready", () => send("/api/ready", {}));
    bind("act-vote", () => { if (draftTarget !== null) send("/api/vote", { targetSeat: draftTarget }); });
    bind("act-abstain", () => send("/api/vote", { targetSeat: null }));
  }

  async function watchLoop() {
    while (true) {
      try {
        if (!session) {
          await new Promise(r => setTimeout(r, 1500));
          await refresh();
          continue;
        }
        // 长轮询走宿主原生 /api/wait：只回 revision、无需 token，也不会撞上 JS 桥接 10s 超时。
        const res = await api("/api/wait?sinceRev=" + Number(rev) + "&timeoutMs=20000");
        if (res && res.revision !== rev && !await refresh()) {
          // 状态拉取快速失败时先退避，避免 revision 持续前进造成紧密重试。
          await new Promise(r => setTimeout(r, 1500));
        }
      } catch (err) {
        if (err && err.status === 401) { await refresh(); continue; }
        await new Promise(r => setTimeout(r, 1500));
        await refresh();
      }
    }
  }

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { privateOpen = false; render(); }
    else refresh();
  });
  window.addEventListener("blur", () => { if (privateOpen) { privateOpen = false; render(); } });
  refresh().then(watchLoop);
})();
</script>
</body>
</html>`;
}
