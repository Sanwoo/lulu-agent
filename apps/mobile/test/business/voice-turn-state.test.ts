import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createDoubaoDuplexV3Protocol,
  createMossLiveProtocol,
  createOpenAiRealtimeProtocol,
} from "../../business/voice/protocol.js";
import {
  VoiceTurnController,
  type VoiceTurnContext,
  type VoiceTurnEffect,
  type VoiceTurnInput,
} from "../../business/voice/turn-controller.js";
import type { NormalizedRealtimeEvent } from "../../business/voice/protocol.js";

const context = (patch: Partial<VoiceTurnContext> = {}): VoiceTurnContext => ({
  phase: "listening",
  purpose: "conversation",
  toolsRunning: 0,
  dispatchingNotice: false,
  hasActiveNotice: false,
  bufferedOutputBytes: 0,
  queuedPlaybackMs: 0,
  ...patch,
});

const event = (value: NormalizedRealtimeEvent): VoiceTurnInput => ({
  kind: "event",
  event: value,
});

const previewContext = (patch: Partial<VoiceTurnContext> = {}) =>
  context({ purpose: "preview", ...patch });

const findEffect = <Kind extends VoiceTurnEffect["kind"]>(
  effects: readonly VoiceTurnEffect[],
  kind: Kind,
) =>
  effects.find(
    (effect): effect is Extract<VoiceTurnEffect, { kind: Kind }> =>
      effect.kind === kind,
  );

test("OpenAI settles a manual cancel once and accepts the next response", () => {
  const turns = new VoiceTurnController(
    createOpenAiRealtimeProtocol().turnSemantics,
  );
  assert.equal(
    turns.dispatch(
      event({ kind: "response_started", responseId: "r1" }),
      context(),
    ).accepted,
    true,
  );

  const interrupted = turns.dispatch(
    { kind: "interrupt", trigger: "manual" },
    context({ phase: "speaking" }),
  );
  const interrupt = findEffect(interrupted.effects, "interrupt");
  assert.ok(interrupt?.cancelEventId);
  assert.equal(turns.isDiscardingOutput, true);
  assert.ok(findEffect(interrupted.effects, "start-cancel-deadline"));

  const cancelled = event(
    {
      kind: "error",
      message: "no active response",
      code: "response_cancel_not_active",
      clientEventId: interrupt.cancelEventId,
    },
  );
  const settled = turns.dispatch(cancelled, context());
  assert.equal(settled.accepted, false);
  assert.ok(findEffect(settled.effects, "clear-cancel-deadline"));
  assert.ok(findEffect(settled.effects, "resume-waiting"));
  assert.equal(turns.isDiscardingOutput, false);
  assert.equal(turns.turnActivity, "waiting_user");

  const repeated = turns.dispatch(cancelled, context());
  assert.equal(repeated.accepted, false);
  assert.deepEqual(repeated.effects, []);

  const next = turns.dispatch(
    event({ kind: "response_started", responseId: "r2" }),
    context(),
  );
  assert.equal(next.accepted, true);
  assert.equal(turns.currentResponseId, "r2");
  assert.equal(turns.isResponseInProgress, true);
  assert.equal(turns.isDiscardingOutput, false);
});

test("a pending cancel ignores terminal events from a different response", () => {
  const turns = new VoiceTurnController(
    createOpenAiRealtimeProtocol().turnSemantics,
  );
  turns.dispatch(
    event({ kind: "response_started", responseId: "r1" }),
    context(),
  );
  const interrupted = turns.dispatch(
    { kind: "interrupt", trigger: "manual" },
    context({ phase: "speaking" }),
  );
  assert.ok(findEffect(interrupted.effects, "interrupt")?.cancelEventId);

  const foreignCancelled = turns.dispatch(
    event({ kind: "response_cancelled", responseId: "r2" }),
    context(),
  );
  assert.equal(foreignCancelled.accepted, false);
  assert.equal(findEffect(foreignCancelled.effects, "clear-cancel-deadline"), undefined);
  assert.equal(turns.isDiscardingOutput, true);
  assert.equal(turns.currentResponseId, "r1");

  const foreignDone = turns.dispatch(
    event({ kind: "response_done", responseId: "r2" }),
    context(),
  );
  assert.equal(foreignDone.accepted, false);
  assert.equal(findEffect(foreignDone.effects, "clear-cancel-deadline"), undefined);
  assert.equal(turns.isDiscardingOutput, true);

  const cancelled = turns.dispatch(
    event({ kind: "response_done", responseId: "r1" }),
    context(),
  );
  assert.equal(cancelled.accepted, false);
  assert.ok(findEffect(cancelled.effects, "clear-cancel-deadline"));
  assert.equal(turns.isDiscardingOutput, false);

  const next = turns.dispatch(
    event({ kind: "response_started", responseId: "r2" }),
    context(),
  );
  assert.equal(next.accepted, true);
  assert.equal(turns.currentResponseId, "r2");
});

test("late cancel acknowledgements stay settled across multiple cancels", () => {
  const turns = new VoiceTurnController(
    createOpenAiRealtimeProtocol().turnSemantics,
  );
  turns.dispatch(
    event({ kind: "response_started", responseId: "r1" }),
    context(),
  );
  const first = turns.dispatch(
    { kind: "interrupt", trigger: "manual" },
    context({ phase: "speaking" }),
  );
  const firstEventId = findEffect(first.effects, "interrupt")?.cancelEventId;
  assert.ok(firstEventId);
  const firstSettled = event(
    {
      kind: "error",
      message: "no active response",
      code: "response_cancel_not_active",
      clientEventId: firstEventId,
    },
  );
  assert.equal(turns.dispatch(firstSettled, context()).accepted, false);

  turns.dispatch(
    event({ kind: "response_started", responseId: "r2" }),
    context(),
  );
  const second = turns.dispatch(
    { kind: "interrupt", trigger: "manual" },
    context({ phase: "speaking" }),
  );
  const secondEventId = findEffect(second.effects, "interrupt")?.cancelEventId;
  assert.ok(secondEventId);
  assert.notEqual(secondEventId, firstEventId);
  assert.equal(
    turns.dispatch(
      event(
        {
          kind: "error",
          message: "no active response",
          code: "response_cancel_not_active",
          clientEventId: secondEventId,
        },
      ),
      context(),
    ).accepted,
    false,
  );

  const lateFirst = turns.dispatch(firstSettled, context());
  assert.equal(lateFirst.accepted, false);
  assert.deepEqual(lateFirst.effects, []);
});

test("Doubao drains locally after response.done without sending a stale cancel", () => {
  const turns = new VoiceTurnController(
    createDoubaoDuplexV3Protocol().turnSemantics,
  );
  turns.dispatch(
    event({ kind: "response_started", responseId: "r" }),
    context(),
  );
  turns.dispatch(
    event({ kind: "audio_started", responseId: "r" }),
    context(),
  );
  turns.dispatch(
    event({ kind: "response_done", responseId: "r" }),
    context({ phase: "speaking" }),
  );
  assert.equal(turns.hasServerResponseDone, true);
  assert.equal(turns.isOutputStreamDone, true);

  const drained = turns.dispatch(
    { kind: "interrupt", trigger: "manual" },
    context({ phase: "speaking" }),
  );
  assert.equal(findEffect(drained.effects, "interrupt"), undefined);
  assert.equal(findEffect(drained.effects, "start-cancel-deadline"), undefined);
  assert.ok(findEffect(drained.effects, "clear-playback"));
  assert.ok(findEffect(drained.effects, "set-listening"));
  const resume = findEffect(drained.effects, "resume-waiting");
  assert.equal(resume?.resetSilence, true);
  assert.equal(turns.currentResponseId, "");
  assert.equal(turns.hasServerResponseDone, false);
});

test("MOSS user speech stays full duplex while a response is playing", () => {
  const turns = new VoiceTurnController(
    createMossLiveProtocol().turnSemantics,
  );
  turns.dispatch(
    event({ kind: "response_started", responseId: "run" }),
    context(),
  );
  turns.dispatch(
    event({ kind: "audio_started", responseId: "run", turnId: "turn" }),
    context(),
  );

  const speaking = turns.dispatch(
    event({ kind: "user_speech_started" }),
    context({ phase: "speaking" }),
  );
  assert.equal(findEffect(speaking.effects, "interrupt"), undefined);
  assert.ok(findEffect(speaking.effects, "pause-timers"));
  assert.equal(turns.turnActivity, "user_speaking");
  assert.equal(turns.currentResponseId, "run");
  assert.equal(turns.isResponseInProgress, true);

  const delta = turns.dispatch(
    event({
      kind: "audio_delta",
      responseId: "run",
      turnId: "turn",
      pcmBase64: "AAAA",
    }),
    context({ phase: "speaking" }),
  );
  assert.equal(delta.accepted, true);
  assert.ok(findEffect(delta.effects, "append-audio"));
  assert.equal(turns.turnActivity, "user_speaking");
});

test("MOSS notice cancellation waits for run identifiers and settles on audio_stop", () => {
  const turns = new VoiceTurnController(
    createMossLiveProtocol().turnSemantics,
  );
  const started = turns.dispatch({ kind: "notice-started" }, context());
  assert.ok(findEffect(started.effects, "pause-timers"));
  assert.ok(findEffect(started.effects, "start-awaiting-timer"));
  assert.equal(turns.turnActivity, "awaiting_reply");

  const cancelled = turns.dispatch(
    {
      kind: "interrupt",
      trigger: "manual",
      responsePending: true,
      resumeWhenIdle: false,
    },
    context(),
  );
  assert.equal(turns.isDiscardingOutput, true);
  const deadline = findEffect(cancelled.effects, "start-cancel-deadline");
  assert.equal(deadline?.waitForResponseIds, true);

  const stopped = turns.dispatch(
    event({
      kind: "audio_stop",
      responseId: "run",
      turnId: "turn",
      reason: "user_interrupt",
    }),
    context(),
  );
  assert.equal(stopped.accepted, false);
  assert.ok(findEffect(stopped.effects, "clear-cancel-deadline"));
  assert.ok(findEffect(stopped.effects, "resume-waiting"));
  assert.equal(turns.isDiscardingOutput, false);
  assert.equal(turns.currentResponseId, "");
  assert.equal(turns.turnActivity, "waiting_user");

  const next = turns.dispatch({ kind: "notice-started" }, context());
  assert.equal(next.accepted, true);
  assert.equal(turns.turnActivity, "awaiting_reply");
});

test("notice and tool transitions pause timers and restart awaiting", () => {
  const turns = new VoiceTurnController(
    createOpenAiRealtimeProtocol().turnSemantics,
  );
  const started = turns.dispatch({ kind: "notice-started" }, context());
  assert.ok(findEffect(started.effects, "start-awaiting-timer"));

  const toolsStarted = turns.dispatch({ kind: "tools-started" }, context());
  assert.ok(findEffect(toolsStarted.effects, "pause-timers"));

  const toolsEnded = turns.dispatch({ kind: "tools-ended" }, context());
  assert.ok(findEffect(toolsEnded.effects, "start-awaiting-timer"));
  assert.equal(turns.turnActivity, "awaiting_reply");

  const drained = turns.dispatch({ kind: "playback-drained" }, context());
  assert.ok(findEffect(drained.effects, "set-listening"));
  assert.ok(findEffect(drained.effects, "resume-waiting"));
  assert.equal(turns.turnActivity, "waiting_user");
});

test("MOSS preview completes once after playback and provider terminal in either order", () => {
  const playbackFirst = new VoiceTurnController(
    createMossLiveProtocol().turnSemantics,
  );
  playbackFirst.dispatch({ kind: "preview-started" }, previewContext());
  const drained = playbackFirst.dispatch(
    { kind: "preview-playback-drained" },
    previewContext({ phase: "speaking" }),
  );
  assert.equal(findEffect(drained.effects, "complete-session"), undefined);
  assert.equal(playbackFirst.isPreviewComplete, false);

  const afterPlayback = playbackFirst.dispatch(
    event({ kind: "response_done", responseId: "run" }),
    previewContext({ phase: "speaking" }),
  );
  assert.equal(afterPlayback.accepted, false);
  assert.equal(
    afterPlayback.effects.filter(
      (effect) => effect.kind === "complete-session",
    ).length,
    1,
  );
  assert.equal(playbackFirst.isPreviewComplete, true);

  const repeatedDrain = playbackFirst.dispatch(
    { kind: "preview-playback-drained" },
    previewContext(),
  );
  assert.deepEqual(repeatedDrain.effects, []);
  const repeatedDone = playbackFirst.dispatch(
    event({ kind: "response_done", responseId: "run" }),
    previewContext(),
  );
  assert.deepEqual(repeatedDone.effects, []);

  const terminalFirst = new VoiceTurnController(
    createMossLiveProtocol().turnSemantics,
  );
  terminalFirst.dispatch({ kind: "preview-started" }, previewContext());
  const afterTerminal = terminalFirst.dispatch(
    event({ kind: "response_done", responseId: "run" }),
    previewContext({ phase: "speaking" }),
  );
  assert.equal(afterTerminal.accepted, true);
  assert.equal(findEffect(afterTerminal.effects, "complete-session"), undefined);
  assert.equal(terminalFirst.hasServerResponseDone, true);
  assert.equal(terminalFirst.isOutputStreamDone, true);

  const afterDrain = terminalFirst.dispatch(
    { kind: "preview-playback-drained" },
    previewContext({ phase: "speaking" }),
  );
  assert.equal(
    afterDrain.effects.filter(
      (effect) => effect.kind === "complete-session",
    ).length,
    1,
  );
  assert.equal(terminalFirst.isPreviewComplete, true);

  const repeated = terminalFirst.dispatch(
    { kind: "preview-playback-drained" },
    previewContext({ phase: "speaking" }),
  );
  assert.deepEqual(repeated.effects, []);
});

test("generated preview completes on playback drain without waiting for a provider terminal", () => {
  const turns = new VoiceTurnController(
    createOpenAiRealtimeProtocol().turnSemantics,
  );
  turns.dispatch({ kind: "preview-started" }, previewContext());
  const drained = turns.dispatch(
    { kind: "preview-playback-drained" },
    previewContext({ phase: "speaking" }),
  );
  assert.equal(
    drained.effects.filter((effect) => effect.kind === "complete-session")
      .length,
    1,
  );
  assert.equal(turns.isPreviewComplete, true);

  const terminal = turns.dispatch(
    event({ kind: "response_done", responseId: "r" }),
    previewContext({ phase: "speaking" }),
  );
  assert.equal(terminal.accepted, false);
  assert.deepEqual(terminal.effects, []);
});

test("a cancelled turn rejects late response-scoped events but keeps genuine provider errors", () => {
  const turns = new VoiceTurnController(
    createOpenAiRealtimeProtocol().turnSemantics,
  );
  turns.dispatch(
    event({ kind: "response_started", responseId: "r1" }),
    context(),
  );
  const interrupted = turns.dispatch(
    { kind: "interrupt", trigger: "manual" },
    context({ phase: "speaking" }),
  );
  assert.ok(findEffect(interrupted.effects, "interrupt")?.cancelEventId);
  assert.equal(turns.isDiscardingOutput, true);

  const lateIgnored = turns.dispatch(
    event({ kind: "ignored", responseId: "r1" }),
    context(),
  );
  assert.equal(lateIgnored.accepted, false);
  assert.deepEqual(lateIgnored.effects, []);

  const lateError = turns.dispatch(
    event({
      kind: "error",
      message: "late response failure",
      code: "response_failed",
      responseId: "r1",
    }),
    context(),
  );
  assert.equal(lateError.accepted, false);
  assert.deepEqual(lateError.effects, []);

  const lateTool = turns.dispatch(
    event({
      kind: "tool_calls",
      responseId: "r1",
      batch: "close",
      calls: [{ callId: "c1", name: "read", argumentsJson: "{}" }],
    }),
    context(),
  );
  assert.equal(lateTool.accepted, false);
  assert.deepEqual(lateTool.effects, []);

  const providerError = turns.dispatch(
    event({
      kind: "error",
      message: "socket authentication failed",
      code: "401",
    }),
    context(),
  );
  assert.equal(providerError.accepted, true);
  assert.equal(turns.isDiscardingOutput, true);
});

test("Doubao cancellation rejects late output events that omit a response id", () => {
  const turns = new VoiceTurnController(
    createDoubaoDuplexV3Protocol().turnSemantics,
  );
  turns.dispatch(
    event({ kind: "audio_delta", responseId: "", pcmBase64: "AAAA" }),
    context({ phase: "speaking" }),
  );
  const interrupted = turns.dispatch(
    { kind: "interrupt", trigger: "manual" },
    context({ phase: "speaking" }),
  );
  assert.ok(findEffect(interrupted.effects, "interrupt"));
  assert.equal(turns.isDiscardingOutput, true);

  const lateOutputs: NormalizedRealtimeEvent[] = [
    { kind: "response_started", responseId: "" },
    { kind: "audio_started", responseId: "" },
    { kind: "audio_delta", responseId: "", pcmBase64: "AAAA" },
    { kind: "audio_done", responseId: "" },
    { kind: "audio_stop", responseId: "" },
    { kind: "text_delta", responseId: "", delta: "obsolete" },
    { kind: "text_done", responseId: "", text: "obsolete" },
    {
      kind: "tool_calls",
      responseId: "",
      calls: [{ callId: "c1", name: "read", argumentsJson: "{}" }],
    },
  ];
  for (const late of lateOutputs) {
    const result = turns.dispatch(event(late), context());
    assert.equal(result.accepted, false, late.kind);
    assert.deepEqual(result.effects, [], late.kind);
  }

  const settled = turns.dispatch(
    event({ kind: "response_done", responseId: "" }),
    context(),
  );
  assert.equal(settled.accepted, false);
  assert.ok(findEffect(settled.effects, "clear-cancel-deadline"));
  assert.equal(turns.isDiscardingOutput, false);
});

test("a cancel settles on response_cancelled without a response id", () => {
  const turns = new VoiceTurnController(
    createDoubaoDuplexV3Protocol().turnSemantics,
  );
  turns.dispatch(
    event({ kind: "audio_delta", responseId: "", pcmBase64: "AAAA" }),
    context({ phase: "speaking" }),
  );
  turns.dispatch(
    { kind: "interrupt", trigger: "manual" },
    context({ phase: "speaking" }),
  );
  assert.equal(turns.isDiscardingOutput, true);

  const settled = turns.dispatch(
    event({ kind: "response_cancelled", responseId: "" }),
    context(),
  );
  assert.equal(settled.accepted, false);
  assert.ok(findEffect(settled.effects, "clear-cancel-deadline"));
  assert.equal(turns.isDiscardingOutput, false);
});

test("MOSS audio-boundary cancellation settles on audio_stop without a response id", () => {
  const turns = new VoiceTurnController(
    createMossLiveProtocol().turnSemantics,
  );
  const interrupted = turns.dispatch(
    {
      kind: "interrupt",
      trigger: "manual",
      responsePending: true,
    },
    context({ phase: "speaking" }),
  );
  assert.ok(findEffect(interrupted.effects, "start-cancel-deadline"));
  assert.equal(turns.isDiscardingOutput, true);

  const settled = turns.dispatch(
    event({ kind: "audio_stop", responseId: "" }),
    context(),
  );
  assert.equal(settled.accepted, false);
  assert.ok(findEffect(settled.effects, "clear-cancel-deadline"));
  assert.equal(turns.isDiscardingOutput, false);
});
