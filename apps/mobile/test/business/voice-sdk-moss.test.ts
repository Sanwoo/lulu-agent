import assert from "node:assert/strict";
import { test } from "node:test";
import { createMossLiveProtocol } from "../../business/voice/protocol.js";
import {
  fixture,
  fixtureTool,
  flush,
  mossTool,
  mossTurn,
} from "../helpers/voice-sdk.js";

test("MOSS combines confirmed tool outputs into one continuation and ignores repeated acknowledgments", async (t) => {
  const h = await fixture(t, createMossLiveProtocol(), [fixtureTool()]);
  h.push({
    action: "response.function_call_arguments.done",
    data: { run_id: "r", call_id: "c1", name: "read", arguments: "{}" },
  });
  await flush();
  h.push({
    action: "conversation.item.created",
    data: { item: { type: "function_call_output", call_id: "c1" } },
  });
  await flush();
  assert.equal(
    h.writes.filter((frame) => frame.action === "response.create").length,
    0,
    "early acknowledgment resumed an unsealed tool batch",
  );
  h.push({
    action: "response.done",
    data: {
      run_id: "r",
      response: {
        output: ["c1", "c2"].map((call_id) => ({
          type: "function_call",
          call_id,
          name: "read",
          arguments: "{}",
        })),
      },
    },
  });
  await flush();
  assert.equal(
    h.writes.filter((frame) => frame.action === "response.create").length,
    0,
  );
  const confirm = (call_id: string) =>
    h.push({
      action: "conversation.item.created",
      data: { item: { type: "function_call_output", call_id } },
    });
  confirm("c1");
  await flush();
  assert.equal(
    h.writes.filter((frame) => frame.action === "response.create").length,
    0,
  );
  confirm("c2");
  await flush();
  const continuation = h.writes.filter(
    (frame) => frame.action === "response.create",
  );
  assert.equal(continuation.length, 1);
  assert.deepEqual(continuation[0].response.call_ids, ["c1", "c2"]);
  confirm("c2");
  await flush();
  assert.equal(
    h.writes.filter((frame) => frame.action === "response.create").length,
    1,
  );
  const calls = h.records.filter(record => record.name === "realtime.tool_call");
  assert.equal(new Set(calls.map(record => record.spanId)).size, 2);
  assert.equal(calls.filter(record => record.endedAt !== undefined).length, 2);
});

test("MOSS releases a written continuation on a same-turn terminal without audio start", async (t) => {
  const h = await fixture(t, createMossLiveProtocol(), [fixtureTool()]);
  const first = mossTool(h, "r1", "c1");
  const next = mossTool(h, "r2", "c2");

  mossTurn(h, "turn-1");
  await flush();
  first.open();
  await flush();
  first.close();
  await flush();
  first.confirm();
  await flush();
  assert.equal(
    h.writes.filter((frame) => frame.action === "response.create").length,
    1,
  );

  h.push({
    action: "response.ended",
    data: { run_id: "r1-reply", turn_id: "turn-1", status: "completed" },
  });
  await flush();
  assert.equal(
    (h.transport as unknown as { createPending: boolean }).createPending,
    false,
  );

  next.open();
  await flush();
  next.close();
  await flush();
  next.confirm();
  await flush();
  const continuations = h.writes.filter(
    (frame) => frame.action === "response.create",
  );
  assert.equal(continuations.length, 2);
  assert.deepEqual(continuations[1].response.call_ids, ["c2"]);
});

test("MOSS releases a written continuation when it returns another tool call", async (t) => {
  const h = await fixture(t, createMossLiveProtocol(), [fixtureTool()]);
  const first = mossTool(h, "r1", "c1");
  const next = mossTool(h, "r2", "c2");

  mossTurn(h, "turn-1");
  await flush();
  first.open();
  await flush();
  first.close();
  await flush();
  first.confirm();
  await flush();
  assert.equal(
    h.writes.filter((frame) => frame.action === "response.create").length,
    1,
  );

  next.open();
  await flush();
  next.close();
  await flush();
  next.confirm();
  await flush();
  const continuations = h.writes.filter(
    (frame) => frame.action === "response.create",
  );
  assert.equal(continuations.length, 2);
  assert.deepEqual(continuations[1].response.call_ids, ["c2"]);
});

test("MOSS releases a written continuation on pure text without audio start", async (t) => {
  const h = await fixture(t, createMossLiveProtocol(), [fixtureTool()]);
  const first = mossTool(h, "r1", "c1");
  const next = mossTool(h, "r2", "c2");

  mossTurn(h, "turn-1");
  await flush();
  first.open();
  await flush();
  first.close();
  await flush();
  first.confirm();
  await flush();

  h.push({
    action: "output.transcript.done",
    data: { run_id: "r1-reply", source_turn: "turn-1", text: "处理完成" },
  });
  await flush();
  next.open();
  await flush();
  next.close();
  await flush();
  next.confirm();
  await flush();
  const continuations = h.writes.filter(
    (frame) => frame.action === "response.create",
  );
  assert.equal(continuations.length, 2);
  assert.deepEqual(continuations[1].response.call_ids, ["c2"]);
});

test("MOSS keeps a written continuation gate through an unrelated run", async (t) => {
  const h = await fixture(t, createMossLiveProtocol(), [fixtureTool()]);
  const first = mossTool(h, "r1", "c1");

  mossTurn(h, "turn-1");
  await flush();
  first.open();
  await flush();
  first.close();
  await flush();
  first.confirm();
  await flush();
  assert.equal(
    (h.transport as unknown as { pendingContinuationTurnId: string })
      .pendingContinuationTurnId,
    "turn-1",
  );

  h.push({
    action: "response.audio.started",
    data: { run_id: "r2", turn_id: "turn-2" },
  });
  await flush();
  h.push({
    action: "response.ended",
    data: { run_id: "r2", turn_id: "turn-2", status: "completed" },
  });
  await flush();
  assert.equal(
    (h.transport as unknown as { createPending: boolean }).createPending,
    true,
  );
  assert.equal(
    h.writes.filter((frame) => frame.action === "response.create").length,
    1,
  );

  h.push({
    action: "response.ended",
    data: { run_id: "r1-reply", turn_id: "turn-1", status: "completed" },
  });
  await flush();
  assert.equal(
    (h.transport as unknown as { createPending: boolean }).createPending,
    false,
  );
});

test("MOSS releases a written continuation from a run_id-only terminal", async (t) => {
  const h = await fixture(t, createMossLiveProtocol(), [fixtureTool()]);
  const first = mossTool(h, "r1", "c1");
  const next = mossTool(h, "r2", "c2");

  first.open();
  await flush();
  first.close();
  await flush();
  first.confirm();
  await flush();
  assert.equal(
    (h.transport as unknown as { pendingContinuationTurnId: string })
      .pendingContinuationTurnId,
    "",
  );
  assert.equal(
    (h.transport as unknown as { createPending: boolean }).createPending,
    true,
  );
  assert.equal(
    h.writes.filter((frame) => frame.action === "response.create").length,
    1,
  );

  h.push({
    action: "response.ended",
    data: { run_id: "r1-reply", status: "completed" },
  });
  await flush();
  assert.equal(
    (h.transport as unknown as { createPending: boolean }).createPending,
    false,
  );

  next.open();
  await flush();
  next.close();
  await flush();
  next.confirm();
  await flush();
  const continuations = h.writes.filter(
    (frame) => frame.action === "response.create",
  );
  assert.equal(continuations.length, 2);
  assert.deepEqual(continuations[1].response.call_ids, ["c2"]);
});

test("MOSS releases a written continuation when its source response is cancelled", async (t) => {
  const h = await fixture(t, createMossLiveProtocol(), [fixtureTool()]);
  const first = mossTool(h, "r1", "c1");
  const next = mossTool(h, "r2", "c2");

  mossTurn(h, "turn-1");
  await flush();
  first.open();
  await flush();
  first.close();
  await flush();
  first.confirm();
  await flush();
  assert.equal(
    (h.transport as unknown as { createPending: boolean }).createPending,
    true,
  );
  assert.equal(
    (h.transport as unknown as { pendingContinuationWritten: boolean })
      .pendingContinuationWritten,
    true,
  );

  h.transport.cancelResponse("r1");
  assert.equal(
    (h.transport as unknown as { createPending: boolean }).createPending,
    false,
  );
  assert.equal(
    (h.transport as unknown as { pendingContinuationWritten: boolean })
      .pendingContinuationWritten,
    false,
  );

  next.open();
  await flush();
  next.close();
  await flush();
  next.confirm();
  await flush();
  const continuations = h.writes.filter(
    (frame) => frame.action === "response.create",
  );
  assert.equal(continuations.length, 2);
  assert.deepEqual(continuations[1].response.call_ids, ["c2"]);
});

test("MOSS preserves an unrelated active voice run across either tool-batch event order", async t => {
  for (const speechFirst of [false, true]) {
    const h = await fixture(t, createMossLiveProtocol(), [fixtureTool()]);
    const speech = { action: "response.audio.started", data: { run_id: "speaking-run", turn_id: "spoken-turn" } };
    if (speechFirst) h.push(speech);
    h.push({ action: "response.done", data: { run_id: "tool-run", response: { output: [{ type: "function_call", call_id: "c", name: "read", arguments: "{}" }] } } });
    await flush();
    if (!speechFirst) h.push(speech);
    h.push({ action: "conversation.item.created", data: { item: { type: "function_call_output", call_id: "c" } } });
    await flush();
    assert.equal(h.writes.filter(frame => frame.action === "response.create").length, 0);
    h.push({ action: "response.ended", data: { run_id: "speaking-run", status: "completed" } });
    await flush();
    assert.equal(h.writes.filter(frame => frame.action === "response.create").length, 1);
  }
});

test("a queued MOSS continuation waits for a newly active run", async (t) => {
  let holdStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    holdStarted = resolve;
  });
  let releaseHold!: () => void;
  const held = new Promise<void>((resolve) => {
    releaseHold = resolve;
  });
  const h = await fixture(t, createMossLiveProtocol(), [fixtureTool()]);
  h.setWrite(async (raw) => {
    if (typeof raw === "string" && JSON.parse(raw).type === "hold") {
      holdStarted();
      await held;
    }
  });
  h.push({
    action: "response.function_call_arguments.done",
    data: { run_id: "tool-run", call_id: "c1", name: "read", arguments: "{}" },
  });
  await flush();
  h.push({
    action: "response.done",
    data: {
      run_id: "tool-run",
      response: {
        output: [
          { type: "function_call", call_id: "c1", name: "read", arguments: "{}" },
        ],
      },
    },
  });
  await flush();

  const blocker = h.transport.write({ type: "hold" });
  await started;
  h.push({
    action: "conversation.item.created",
    data: { item: { type: "function_call_output", call_id: "c1" } },
  });
  await flush();
  assert.equal(
    (h.transport as unknown as { createPending: boolean }).createPending,
    true,
  );

  h.push({
    action: "response.audio.started",
    data: { run_id: "speaking-run", turn_id: "spoken-turn" },
  });
  await flush();
  assert.equal(
    (h.transport as unknown as { activeResponse: string }).activeResponse,
    "speaking-run",
  );

  releaseHold();
  await blocker;
  await h.transport.pendingWrites;
  await flush();
  assert.equal(
    h.writes.filter((frame) => frame.action === "response.create").length,
    0,
  );

  h.push({
    action: "response.ended",
    data: { run_id: "speaking-run", status: "completed" },
  });
  await flush();
  const continuation = h.writes.filter(
    (frame) => frame.action === "response.create",
  );
  assert.equal(continuation.length, 1);
  assert.deepEqual(continuation[0].response.call_ids, ["c1"]);
});

test("MOSS keeps queued continuations FIFO across a later active run", async (t) => {
  let holdStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    holdStarted = resolve;
  });
  let releaseHold!: () => void;
  const held = new Promise<void>((resolve) => {
    releaseHold = resolve;
  });
  const h = await fixture(t, createMossLiveProtocol(), [fixtureTool()]);
  h.setWrite(async (raw) => {
    if (typeof raw === "string" && JSON.parse(raw).type === "hold") {
      holdStarted();
      await held;
    }
  });
  const openTool = (runId: string, callId: string) =>
    h.push({
      action: "response.function_call_arguments.done",
      data: { run_id: runId, call_id: callId, name: "read", arguments: "{}" },
    });
  const closeTool = (runId: string, callId: string) =>
    h.push({
      action: "response.done",
      data: {
        run_id: runId,
        response: {
          output: [
            { type: "function_call", call_id: callId, name: "read", arguments: "{}" },
          ],
        },
      },
    });
  const confirm = (callId: string) =>
    h.push({
      action: "conversation.item.created",
      data: { item: { type: "function_call_output", call_id: callId } },
    });

  mossTurn(h, "turn-1");
  await flush();
  openTool("r1", "c1");
  await flush();
  closeTool("r1", "c1");
  await flush();

  const blocker = h.transport.write({ type: "hold" });
  await started;
  confirm("c1");
  await flush();
  assert.equal(
    (h.transport as unknown as { pendingContinuationResponseId: string })
      .pendingContinuationResponseId,
    "r1",
  );

  h.push({
    action: "response.audio.started",
    data: { run_id: "r2", turn_id: "turn-2" },
  });
  await flush();
  openTool("r3", "c3");
  await flush();
  closeTool("r3", "c3");
  await flush();
  confirm("c3");
  await flush();
  assert.deepEqual(
    [
      ...(h.transport as unknown as {
        continuationCalls: Map<string, Set<string>>;
      }).continuationCalls.keys(),
    ],
    ["r1", "r3"],
  );

  h.push({ action: "response.ended", data: { run_id: "r2", status: "completed" } });
  await flush();
  assert.equal(
    (h.transport as unknown as { createPending: boolean }).createPending,
    true,
  );
  assert.equal(
    h.writes.filter((frame) => frame.action === "response.create").length,
    0,
  );

  releaseHold();
  await blocker;
  await h.transport.pendingWrites;
  await flush();
  let continuations = h.writes.filter(
    (frame) => frame.action === "response.create",
  );
  assert.equal(continuations.length, 1);
  assert.deepEqual(continuations[0].response.call_ids, ["c1"]);

  h.push({
    action: "response.audio.started",
    data: { run_id: "r1-reply", turn_id: "turn-r1-reply" },
  });
  await flush();
  h.push({
    action: "response.ended",
    data: { run_id: "r1-reply", turn_id: "turn-1", status: "completed" },
  });
  await flush();
  continuations = h.writes.filter(
    (frame) => frame.action === "response.create",
  );
  assert.equal(continuations.length, 2);
  assert.deepEqual(continuations[1].response.call_ids, ["c3"]);
});

