import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_UNDERCOVER_RULES,
  recommendedUndercoverRules,
  shuffleSeats,
  validateUndercoverRules,
} from "../../business/plugins/builtin/undercover/setup.js";
import {
  UNDERCOVER_WORD_PAIRS,
  selectWordPair,
  validateWordDeck,
} from "../../business/plugins/builtin/undercover/words.js";
import {
  ZERO_INT,
  assertRuleError,
  confirmAllDeals,
  makeEngine,
} from "../helpers/undercover.js";

test("undercover word deck, rules validation and deterministic selection", () => {
  assert.deepEqual(validateWordDeck(), []);
  assert.ok(UNDERCOVER_WORD_PAIRS["zh-CN"].length >= 80);
  assert.ok(UNDERCOVER_WORD_PAIRS["en-US"].length >= 40);

  const first = selectWordPair("zh-CN", ZERO_INT);
  assert.deepEqual([first.civilianWord, first.undercoverWord], ["可乐", "雪碧"]);
  const next = selectWordPair("zh-CN", ZERO_INT, first.key);
  assert.notEqual(next.key, first.key, "a rematch must not repeat the previous word pair");

  const swapped = selectWordPair("en-US", max => (max === 2 ? 1 : 0));
  assert.deepEqual([swapped.civilianWord, swapped.undercoverWord], ["tea", "coffee"]);

  const shuffled = shuffleSeats([1, 2, 3, 4, 5], () => 1);
  assert.deepEqual([...shuffled].sort(), [1, 2, 3, 4, 5]);
  assert.notDeepEqual(shuffled, [1, 2, 3, 4, 5]);

  assert.equal(validateUndercoverRules(DEFAULT_UNDERCOVER_RULES).valid, true);
  assert.equal(validateUndercoverRules(recommendedUndercoverRules(12)).valid, true);
  const invalid = validateUndercoverRules({ ...DEFAULT_UNDERCOVER_RULES, playerCount: 3 });
  assert.deepEqual(invalid, {
    valid: false,
    stage: "validate_rules",
    code: "ERR_UNDERCOVER_INVALID_RULES",
    reason: "人数必须在 4–12 人之间（当前 3 人）",
  });
  const camp = validateUndercoverRules({ ...DEFAULT_UNDERCOVER_RULES, playerCount: 4, undercoverCount: 1, blankCount: 1 });
  assert.equal(camp.valid, false);
  assert.match(camp.valid === false ? camp.reason : "", /平民人数（2）必须严格多于卧底阵营人数（2）/);
});

test("on-device dealing keeps words private, enforces order, and settles votes without auto-advancing", () => {
  const { engine, clock } = makeEngine();
  engine.openLobby();
  assert.equal(engine.getPhase(), "lobby");
  engine.updateRules({ playerCount: 6, undercoverCount: 1, blankCount: 0 });

  engine.startMatch();
  assert.equal(engine.getPhase(), "dealing");
  assert.equal(engine.getDealingCurrentSeat(), 1);
  assert.equal(engine.getSeatRole(2), "undercover");
  assert.equal(engine.getSeatRole(3), "civilian");

  const publicState = engine.projectPublicState();
  assert.ok(publicState.seats.every(seat => seat.revealedRole === null));
  assert.equal(publicState.dealingReveal, null);
  const serialized = JSON.stringify(publicState);
  assert.equal(serialized.includes("雪碧") || serialized.includes("可乐"), false, "public state must never leak the word deck");

  assert.equal(engine.getPrivateSeatView(1).word, "可乐");
  assert.equal(engine.getPrivateSeatView(2).word, "雪碧");
  assert.equal(engine.getPrivateSeatView(2).blank, false);

  assertRuleError(() => engine.revealDealForSeat(3, true), "undercover_reveal_deal", "ERR_UNDERCOVER_INVALID_SEAT");
  engine.revealDealForSeat(1, true);
  assert.deepEqual(engine.projectPublicState().dealingReveal, { seat: 1, word: "可乐" });
  engine.revealDealForSeat(1, false);
  assert.equal(engine.projectPublicState().dealingReveal, null);

  assertRuleError(() => engine.confirmDeal(3), "undercover_confirm_deal", "ERR_UNDERCOVER_INVALID_SEAT");
  engine.confirmDeal(1);
  assert.equal(engine.getDealingCurrentSeat(), 2);
  confirmAllDeals(engine);
  assert.equal(engine.getPhase(), "round_intro");
  assert.equal(engine.getRound(), 1);
  assert.deepEqual(engine.projectPublicState().speakingOrder, [1, 2, 3, 4, 5, 6]);

  engine.startSpeaking();
  assert.equal(engine.getPhase(), "speaking");
  assert.equal(engine.getSpeakingSeat(), 1);
  clock.value += 10_000;
  assert.deepEqual(engine.tick(clock.value), { remainingMs: 20_000, expired: false });
  clock.value += 25_000;
  assert.deepEqual(engine.tick(clock.value), { remainingMs: 0, expired: true });
  assert.equal(engine.getSpeakingSeat(), 1, "timer expiry must not auto-advance the speaker");
  assert.deepEqual(engine.tick(clock.value), { remainingMs: 0, expired: false }, "expiry must only be announced once");

  engine.nextSpeaker();
  assert.equal(engine.getSpeakingSeat(), 2);
  for (let seat = 2; seat <= 6; seat += 1) engine.nextSpeaker();
  assert.equal(engine.getPhase(), "voting");

  engine.addHostVote(2);
  engine.addHostVote(2);
  engine.addHostVote(3);
  assertRuleError(() => engine.removeHostVote(4), "undercover_remove_host_vote", "ERR_UNDERCOVER_INVALID_SEAT");
  engine.closeVoting();

  const state = engine.projectPublicState();
  assert.equal(state.phase, "game_over");
  assert.equal(state.winner, "civilians");
  assert.equal(state.winReason, "all_undercover_camp_eliminated");
  assert.deepEqual(state.lastEliminated, { seat: 2, role: "undercover" });
  assert.equal(state.revealedSeats?.length, 6);
  assert.deepEqual(state.revealedSeats?.find(seat => seat.seat === 3), { seat: 3, role: "civilian", word: "可乐" });
  assert.deepEqual(state.revealedSeats?.find(seat => seat.seat === 2), { seat: 2, role: "undercover", word: "雪碧" });
  assert.equal(state.roundSummaries.length, 1);
  assert.deepEqual(state.roundSummaries[0]?.tally, [
    { seat: 2, votes: 2 },
    { seat: 1, votes: 0 },
    { seat: 3, votes: 1 },
    { seat: 4, votes: 0 },
    { seat: 5, votes: 0 },
    { seat: 6, votes: 0 },
  ].sort((a, b) => b.votes - a.votes || a.seat - b.seat));

  engine.playAgain();
  assert.equal(engine.getPhase(), "lobby");
  assert.equal(engine.getRound(), 0);
  assert.ok(engine.projectPublicState().seats.every(seat => seat.alive && !seat.dealtConfirmed));
});

test("ties, parity wins, pause semantics and replay word rotation are enforced", () => {
  const { engine, clock } = makeEngine({ playerCount: 4, undercoverCount: 1, blankCount: 0 });
  engine.openLobby();
  engine.startMatch();
  confirmAllDeals(engine);
  engine.startVoting();
  engine.addHostVote(1);
  engine.addHostVote(2);
  engine.closeVoting();
  const tie = engine.projectPublicState();
  assert.equal(tie.phase, "vote_reveal");
  assert.equal(tie.winner, null);
  assert.equal(tie.lastEliminated, null);
  assert.equal(tie.roundSummaries[0]?.tied, true);

  engine.nextRound();
  assert.equal(engine.getPhase(), "round_intro");
  assert.deepEqual(engine.projectPublicState().speakingOrder, [2, 3, 4, 1]);
  engine.startVoting();
  engine.addHostVote(1);
  engine.closeVoting();
  assert.equal(engine.projectPublicState().winner, null, "one civilian out must not end the match yet");

  engine.nextRound();
  engine.startVoting();
  engine.addHostVote(3);
  engine.closeVoting();
  const parity = engine.projectPublicState();
  assert.equal(parity.phase, "game_over");
  assert.equal(parity.winner, "undercover");
  assert.equal(parity.winReason, "undercover_parity");

  // 暂停冻结计时与所有会推进对局的规则动作，但允许恢复。
  const second = makeEngine({ playerCount: 4, undercoverCount: 1, blankCount: 0 });
  second.engine.openLobby();
  second.engine.startMatch();
  confirmAllDeals(second.engine);
  second.engine.startSpeaking();
  second.clock.value += 5_000;
  second.engine.tick(second.clock.value);
  assert.equal(second.engine.projectPublicState().speechRemainingMs, 25_000);
  assert.equal(second.engine.setPaused(true), true);
  second.clock.value += 30_000;
  assert.deepEqual(second.engine.tick(second.clock.value), { remainingMs: 25_000, expired: false });
  assertRuleError(() => second.engine.nextSpeaker(), "undercover_next_speaker", "ERR_UNDERCOVER_PAUSED");
  second.engine.setPaused(false);
  second.clock.value += 5_000;
  assert.deepEqual(second.engine.tick(second.clock.value), { remainingMs: 20_000, expired: false });

  // 再来一局必须换词对，不能沿用上一局。
  const rotation = makeEngine({ playerCount: 4, undercoverCount: 1, blankCount: 0 });
  rotation.engine.openLobby();
  rotation.engine.startMatch();
  const firstCivilian = rotation.engine.getPrivateSeatView(1).word;
  confirmAllDeals(rotation.engine);
  rotation.engine.startVoting();
  rotation.engine.addHostVote(2);
  rotation.engine.closeVoting();
  assert.equal(rotation.engine.getPhase(), "game_over");
  rotation.engine.playAgain();
  rotation.engine.startMatch();
  const secondCivilian = rotation.engine.getPrivateSeatView(1).word;
  assert.notEqual(secondCivilian, firstCivilian, "rematch must rotate to another word pair");
});

test("game over keeps the settled reveal intact and defers rule changes to the next lobby", () => {
  const { engine } = makeEngine({ playerCount: 4, undercoverCount: 1, blankCount: 0 });
  engine.openLobby();
  engine.startMatch();
  confirmAllDeals(engine);
  engine.startVoting();
  engine.addHostVote(2);
  engine.closeVoting();
  assert.equal(engine.getPhase(), "game_over");
  const settled = engine.projectPublicState();
  assert.equal(settled.revealedSeats?.length, 4);
  assert.deepEqual(settled.seats.map(seat => seat.revealedRole), ["civilian", "undercover", "civilian", "civilian"]);

  assertRuleError(
    () => engine.updateRules({ speechSeconds: 30 }),
    "undercover_rules",
    "ERR_UNDERCOVER_INVALID_PHASE",
  );
  const after = engine.projectPublicState();
  assert.deepEqual(after.seats.map(seat => seat.revealedRole), ["civilian", "undercover", "civilian", "civilian"]);
  assert.deepEqual(after.revealedSeats, settled.revealedSeats);
  assert.equal(after.winner, settled.winner);

  // 终局仍可为下一局改昵称，再来一局后保留。
  engine.setNickname(3, "新玩家");
  engine.playAgain();
  assert.equal(engine.projectPublicState().seats.find(seat => seat.seat === 3)?.nickname, "新玩家");
});

