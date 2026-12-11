import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { UndercoverLanCompanion, renderCompanionMobileHtml } from "../../business/plugins/builtin/undercover/lan-companion.js";
import { undercoverDefinition } from "../../business/plugins/builtin/undercover/plugin.js";
import { DEFAULT_UNDERCOVER_RULES } from "../../business/plugins/builtin/undercover/setup.js";
import {
  UNDERCOVER_PLUGIN_ID,
  type UndercoverCommand,
  type UndercoverLanStatus,
  type UndercoverPublicState,
} from "../../shared/plugin-public/undercover.js";
import {
  LanRoomBroker,
  createLanRoomCapability,
} from "../../business/capabilities/lan-room.js";
import { PluginHost } from "../../business/plugins/core/host.js";
import {
  FakeNativeLanRoomPort,
  assertRuleError,
  confirmAllDeals,
  lanRules,
  makeEngine,
  makeLanRequest,
  parseJson,
} from "../helpers/undercover.js";

test("LAN companion authenticates seats, isolates private words, and accepts ready/vote/re-vote via HTTP", async () => {
  const { engine } = makeEngine(lanRules({ playerCount: 6, undercoverCount: 1, blankCount: 1 }));
  engine.openLobby();

  const companion = new UndercoverLanCompanion({
    engine,
    isPaused: () => engine.isPaused(),
    onClaimsChanged: () => {},
    onAuthenticatedAction: async (seat, payload) => {
      if (payload.action === "ready") engine.confirmDeal(seat);
      else engine.castLanVote(seat, payload.targetSeat);
    },
  });

  const claim = async (seat: number, token?: string) => companion.handleHttpRequest(
    makeLanRequest("POST", "/api/claim", { body: { seat, ...(token ? { token } : {}) } }),
  );
  const tokens = new Map<number, string>();
  for (let seat = 1; seat <= 6; seat += 1) {
    const res = await claim(seat);
    const json = parseJson(res);
    assert.equal(res.status, 200);
    tokens.set(seat, json.seatToken);
    assert.equal(json.view.phase, "lobby");
  }
  assert.equal(new Set(tokens.values()).size, 6, "each seat gets a distinct token");

  const hijack = await claim(1);
  assert.equal(hijack.status, 403);
  assert.deepEqual(parseJson(hijack), { ok: false, stage: "lan_claim", code: "ERR_LAN_SEAT_ALREADY_CLAIMED", reason: "1 号座位已被其他设备认领" });
  const reclaim = await claim(1, tokens.get(1));
  assert.equal(reclaim.status, 200);
  assert.equal(parseJson(reclaim).seatToken, tokens.get(1));

  const lobby = parseJson(await companion.handleHttpRequest(makeLanRequest("GET", "/api/lobby")));
  assert.equal(lobby.playerCount, 6);
  assert.ok(lobby.seats.every((seat: { claimed: boolean }) => seat.claimed));
  assert.equal(JSON.stringify(lobby).includes("可乐") || JSON.stringify(lobby).includes("雪碧"), false);

  engine.startMatch();
  assert.equal(engine.getPhase(), "dealing");
  const word = parseJson(await companion.handleHttpRequest(
    makeLanRequest("POST", "/api/word", { body: { seat: 1, token: tokens.get(1) } }),
  ));
  assert.equal(word.word, "可乐");
  assert.equal(word.blank, false);
  const blankWord = parseJson(await companion.handleHttpRequest(
    makeLanRequest("POST", "/api/word", { body: { seat: 3, token: tokens.get(3) } }),
  ));
  assert.equal(blankWord.word, null);
  assert.equal(blankWord.blank, true);

  const snoop = await companion.handleHttpRequest(
    makeLanRequest("POST", "/api/word", { body: { seat: 1, token: tokens.get(5) } }),
  );
  assert.equal(snoop.status, 401);
  assert.equal(parseJson(snoop).code, "ERR_LAN_UNAUTHORIZED_TOKEN");

  for (let seat = 1; seat <= 6; seat += 1) {
    const ready = await companion.handleHttpRequest(
      makeLanRequest("POST", "/api/ready", { body: { seat, token: tokens.get(seat) } }),
    );
    assert.equal(ready.status, 200);
  }
  assert.equal(engine.getPhase(), "round_intro");
  assert.equal(companion.readySeats().length, 6);
  // 最后一人确认后阶段已推进，弱网重试仍必须幂等成功。
  const retryReady = await companion.handleHttpRequest(
    makeLanRequest("POST", "/api/ready", { body: { seat: 6, token: tokens.get(6) } }),
  );
  assert.equal(retryReady.status, 200);
  assert.equal(parseJson(retryReady).view.dealtConfirmed, true);

  engine.startVoting();
  assert.equal(engine.getPhase(), "voting");
  const vote = async (seat: number, targetSeat: number | null, token = tokens.get(seat)) =>
    companion.handleHttpRequest(makeLanRequest("POST", "/api/vote", { body: { seat, token, targetSeat } }));

  const selfVote = await vote(1, 1);
  assert.equal(selfVote.status, 400);
  assert.equal(parseJson(selfVote).code, "ERR_UNDERCOVER_SELF_VOTE");

  const firstVote = await vote(1, 2);
  assert.equal(firstVote.status, 200);
  assert.equal(parseJson(firstVote).view.voteTarget, 2);
  const reVote = await vote(1, 4);
  assert.equal(reVote.status, 200);
  assert.equal(parseJson(reVote).view.voteSubmitted, true);
  assert.equal(parseJson(reVote).view.voteTarget, 4);
  await vote(2, null);
  assert.equal(engine.getLanVoteTarget(2), null);

  engine.closeVoting();
  const result = engine.projectPublicState();
  assert.equal(result.phase, "vote_reveal");
  assert.deepEqual(result.lastEliminated, { seat: 4, role: "civilian" });
  assert.equal(result.voteTally?.find(item => item.seat === 4)?.votes, 1);
  assert.equal(result.voteTally?.find(item => item.seat === 2)?.votes, 0, "abstain must not count as a vote");
  assert.equal(companion.claimedSeats().length, 6);

  // 长轮询：已有更新立即返回，否则按超时返回同一 revision。
  const currentRevision = engine.getRevision();
  companion.noteRevision(currentRevision);
  const immediate = parseJson(await companion.handleHttpRequest(
    makeLanRequest("POST", "/api/wait", { body: { seat: 1, token: tokens.get(1)!, sinceRev: 0, timeoutMs: 10 } }),
  ));
  assert.equal(immediate.revision, currentRevision);
  const started = Date.now();
  const timedOut = parseJson(await companion.handleHttpRequest(
    makeLanRequest("POST", "/api/wait", { body: { seat: 1, token: tokens.get(1)!, sinceRev: currentRevision, timeoutMs: 40 } }),
  ));
  assert.ok(Date.now() - started >= 30, "an unchanged revision must wait for the timeout");
  assert.equal(timedOut.revision, currentRevision);

  assert.equal(companion.releaseSeatToken(5), true);
  assert.deepEqual(companion.claimedSeats(), [1, 2, 3, 4, 6]);
  companion.pruneOutOfRangeClaims(4);
  assert.deepEqual(companion.claimedSeats(), [1, 2, 3, 4]);

  // 对局开始后不允许新增占座，必须由原设备凭 token 重连。
  const lateClaim = await companion.handleHttpRequest(makeLanRequest("POST", "/api/claim", { body: { seat: 6 } }));
  assert.equal(lateClaim.status, 400);
  assert.equal(parseJson(lateClaim).code, "ERR_UNDERCOVER_INVALID_PHASE");
});

test("plugin opens a LAN room for the whole lobby and closes it when switching back to on-device words", async () => {
  const nativeLan = new FakeNativeLanRoomPort();
  const lanBroker = new LanRoomBroker();
  lanBroker.attachNativePort(nativeLan);
  const db = new DatabaseSync(":memory:");
  const host = new PluginHost(
    db,
    [undercoverDefinition({ sleep: async () => {}, speakerTickMs: 0 })],
    { createLanCapability: (manifest, scope) => createLanRoomCapability(manifest, scope, lanBroker) },
  );
  try {
    await host.startPlugin(UNDERCOVER_PLUGIN_ID);
    const readState = () => host.snapshot(UNDERCOVER_PLUGIN_ID).state as unknown as UndercoverPublicState;
    const send = (command: UndercoverCommand & { stageInputId?: string }) => {
      const id = command.stageInputId ?? readState().stageInputId ?? undefined;
      const payload = id ? { ...command, stageInputId: id } : command;
      return host.sendCommand<UndercoverCommand & { stageInputId?: string }, UndercoverPublicState>(
        UNDERCOVER_PLUGIN_ID,
        payload,
      );
    };

    await send({ type: "update_rules", patch: { surfaceMode: "lan_companion", playerCount: 6, undercoverCount: 1, blankCount: 0 } });
    await send({ type: "open_lobby" });
    const lan: UndercoverLanStatus = readState().lan;
    assert.equal(lan.active, true);
    assert.equal(lan.port, 43120);
    assert.equal(lan.baseUrl, "http://192.168.31.88:43120");
    assert.equal(nativeLan.rooms.size, 1);

    const roomId = [...nativeLan.rooms.keys()][0]!;
    const claim = await nativeLan.simulateHttp(roomId, { method: "POST", path: "/api/claim", body: { seat: 1, nickname: "阿伟" } });
    assert.equal(claim.status, 200);
    const token = claim.json.seatToken;
    assert.equal(readState().seats[0]?.nickname, "阿伟");
    assert.deepEqual(readState().lan.claimedSeats, [1]);

    const state = await nativeLan.simulateHttp(roomId, { method: "POST", path: "/api/state", body: { seat: 1, token } });
    assert.equal(state.status, 200);
    assert.equal(state.json.view.nickname, "阿伟");

    // 真实扫码局里主持人可用「结束发词」兜底未扫码的座位，避免卡死在 dealing。
    await send({ type: "start_match" });
    assert.equal(readState().phase, "dealing");
    assert.equal(readState().lastHostSpeech, "请依次查看自己的词。", "the latest host announcement must reach the stage capsule");
    const dealInput = readState().stageInputId;
    assert.ok(dealInput);
    await send({ type: "finish_dealing", stageInputId: dealInput });
    assert.equal(readState().phase, "round_intro");
    assert.ok(readState().seats.every(seat => seat.dealtConfirmed));

    await send({ type: "exit_to_idle" });
    assert.equal(readState().lan.active, false, "leaving the match must close the LAN room");
    assert.equal(nativeLan.rooms.size, 0);

    // 回到大厅后仍在扫码模式，重新开房；大厅内切回本机模式必须立即关闭房间。
    await send({ type: "open_lobby" });
    assert.equal(readState().lan.active, true);
    assert.equal(nativeLan.rooms.size, 1);
    await send({ type: "update_rules", patch: { surfaceMode: "on_device" } });
    assert.equal(readState().rules.surfaceMode, "on_device");
    assert.equal(readState().lan.active, false);
    assert.equal(nativeLan.rooms.size, 0);
  } finally {
    lanBroker.close();
    await host.close();
    db.close();
  }
});

test("LAN claim validates nicknames before committing a seat token and never leaves a ghost claim", async () => {
  const { engine } = makeEngine(lanRules({ playerCount: 4, undercoverCount: 1, blankCount: 0 }));
  engine.openLobby();
  const companion = new UndercoverLanCompanion({
    engine,
    isPaused: () => engine.isPaused(),
    onClaimsChanged: () => {},
    onAuthenticatedAction: async (seat, payload) => {
      if (payload.action === "ready") engine.confirmDeal(seat);
      else engine.castLanVote(seat, payload.targetSeat);
    },
  });

  const invalid = await companion.handleHttpRequest(
    makeLanRequest("POST", "/api/claim", { body: { seat: 1, nickname: "这个名字明显超过十六个字符长度限制" } }),
  );
  assert.equal(invalid.status, 400);
  assert.equal(parseJson(invalid).code, "ERR_UNDERCOVER_INVALID_RULES");
  assert.deepEqual(companion.claimedSeats(), [], "a rejected nickname must not reserve the seat");

  const valid = await companion.handleHttpRequest(
    makeLanRequest("POST", "/api/claim", { body: { seat: 1, nickname: "阿伟" } }),
  );
  assert.equal(valid.status, 200);
  assert.deepEqual(companion.claimedSeats(), [1]);

  // 终局仍允许新玩家扫码入场，昵称保留到下一局，且不会产生幽灵占座。
  engine.startMatch();
  confirmAllDeals(engine);
  engine.startVoting();
  for (const voter of [1, 3, 4]) engine.castLanVote(voter, 2);
  engine.closeVoting();
  assert.equal(engine.getPhase(), "game_over");
  const lateClaim = await companion.handleHttpRequest(
    makeLanRequest("POST", "/api/claim", { body: { seat: 2, nickname: "新玩家" } }),
  );
  assert.equal(lateClaim.status, 200);
  assert.deepEqual(companion.claimedSeats(), [1, 2]);
  assert.equal(parseJson(lateClaim).view.nickname, "新玩家");
  engine.playAgain();
  assert.equal(engine.projectPublicState().seats.find(seat => seat.seat === 2)?.nickname, "新玩家");
});

test("LAN dealing can be finished by the host before or after some phones confirm", () => {
  const { engine } = makeEngine(lanRules({ playerCount: 6, undercoverCount: 1, blankCount: 0 }));
  engine.openLobby();
  engine.startMatch();
  assert.equal(engine.getPhase(), "dealing");
  assert.equal(engine.getDealingCurrentSeat(), null, "LAN dealing must expose words only on phones");
  // 一名玩家确认后仍保持汇总视图，剩余未确认座位不能把对局卡死在 dealing。
  engine.confirmDeal(1);
  assert.equal(engine.getPhase(), "dealing");
  assert.equal(engine.getDealingCurrentSeat(), null);
  assert.equal(engine.projectPublicState().seats.filter(seat => seat.dealtConfirmed).length, 1);
  engine.finishDealing();
  assert.equal(engine.getPhase(), "round_intro");
  assert.equal(engine.getRound(), 1);
  assert.ok(engine.projectPublicState().seats.every(seat => seat.dealtConfirmed));

  const { engine: onDevice } = makeEngine();
  onDevice.openLobby();
  onDevice.startMatch();
  assertRuleError(
    () => onDevice.finishDealing(),
    "undercover_finish_dealing",
    "ERR_UNDERCOVER_INVALID_PHASE",
  );
});

test("duplicate ready stays idempotent after dealing advances and preserves another seat's reveal", () => {
  const { engine } = makeEngine({ playerCount: 4, undercoverCount: 1, blankCount: 0 });
  engine.openLobby();
  engine.startMatch();

  engine.confirmDeal(1);
  assert.equal(engine.getPhase(), "dealing");
  engine.revealDealForSeat(2, true);
  assert.equal(engine.projectPublicState().dealingReveal?.seat, 2);

  // 已确认座位的重试既不能推进座位，也不能清掉当前座位正在展示的词。
  engine.confirmDeal(1);
  assert.equal(engine.projectPublicState().dealingReveal?.seat, 2);

  engine.confirmDeal(2);
  engine.confirmDeal(3);
  engine.confirmDeal(4);
  assert.equal(engine.getPhase(), "round_intro");
  // 并发请求的第二个副本可能在队列中晚于阶段推进；仍应幂等成功而不是报错。
  engine.confirmDeal(4);
  assert.equal(engine.getPhase(), "round_intro");
});

test("LAN player page uses native wait and keeps credentials out of URLs", () => {
  const html = renderCompanionMobileHtml();
  assert.ok(html.includes('api("/api/state", {'), "state reads must stay POST");
  assert.ok(html.includes('/api/wait?sinceRev='), "wait must use the native GET endpoint");
  assert.equal(html.includes("token="), false, "no seat token may be placed in a URL");
  assert.equal(html.includes("/api/state?"), false, "state reads must not fall back to a query string");
});

test("LAN player page script parses as valid JavaScript", () => {
  const html = renderCompanionMobileHtml();
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1];
  assert.ok(script, "player page must include one inline script");
  // Parse only; DOM globals are not executed. This catches template-literal syntax
  // errors that substring assertions cannot see.
  assert.doesNotThrow(() => new Function(script));
});

test("concurrent LAN ready requests both succeed and advance exactly once", async () => {
  const { engine } = makeEngine(lanRules({ playerCount: 4, undercoverCount: 1, blankCount: 0 }));
  engine.openLobby();
  let releaseReady!: () => void;
  const readyGate = new Promise<void>(resolve => { releaseReady = resolve; });
  const companion = new UndercoverLanCompanion({
    engine,
    isPaused: () => engine.isPaused(),
    onClaimsChanged: () => {},
    onAuthenticatedAction: async (seat, payload) => {
      if (payload.action === "ready") await readyGate;
      if (payload.action === "ready") engine.confirmDeal(seat);
      else engine.castLanVote(seat, payload.targetSeat);
    },
  });

  const tokens = new Map<number, string>();
  for (let seat = 1; seat <= 4; seat += 1) {
    const res = await companion.handleHttpRequest(
      makeLanRequest("POST", "/api/claim", { body: { seat } }),
    );
    assert.equal(res.status, 200);
    tokens.set(seat, parseJson(res).seatToken);
  }
  engine.startMatch();
  for (const seat of [1, 2, 3]) engine.confirmDeal(seat);
  assert.equal(engine.getPhase(), "dealing");
  assert.equal(engine.projectPublicState().seats.filter(seat => seat.dealtConfirmed).length, 3);

  const ready = () => companion.handleHttpRequest(
    makeLanRequest("POST", "/api/ready", { body: { seat: 4, token: tokens.get(4) } }),
  );
  const first = ready();
  const second = ready();
  releaseReady();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.equal(engine.getPhase(), "round_intro");
  assert.deepEqual(companion.readySeats(), [1, 2, 3, 4]);
});
