import assert from "node:assert/strict";
import { test } from "node:test";
import { tool } from "@openai/agents-realtime";
import {
  createDoubaoDuplexV3Protocol,
  createOpenAiRealtimeProtocol,
} from "../../business/voice/protocol.js";
import { fixture, fixtureTool, flush } from "../helpers/voice-sdk.js";

test("Doubao executes a multi-call tool batch and returns both outputs without a local continuation", async (t) => {
  const h = await fixture(t, createDoubaoDuplexV3Protocol(), [fixtureTool()]);
  h.push({ type: "response.created", response: { id: "r" } });
  h.push({
    type: "response.function_call_arguments.done",
    response_id: "r",
    items: [
      { call_id: "c1", name: "read", arguments: "{}" },
      { call_id: "c2", name: "read", arguments: "{}" },
    ],
  });
  await flush();
  const outputs = h.writes.filter(
    (frame) =>
      frame.type === "conversation.item.create" &&
      frame.items?.[0]?.role === "tool",
  );
  assert.equal(outputs.length, 2);
  assert.deepEqual(
    outputs.map((frame) => frame.items[0].call_id),
    ["c1", "c2"],
  );
  assert.equal(
    h.writes.filter((frame) => frame.type === "response.create").length,
    0,
    "Doubao must let the provider resume after tool outputs",
  );
});

test("OpenAI resumes with the provider's new response id after each tool batch", async (t) => {
  const h = await fixture(t, createOpenAiRealtimeProtocol(), [fixtureTool()]);
  h.push({ type: "response.created", response: { id: "r" } });
  for (const id of ["c1", "c2"])
    h.push({
      type: "response.function_call_arguments.done",
      response_id: "r",
      call_id: id,
      name: "read",
      arguments: "{}",
    });
  await flush();
  assert.equal(
    h.writes.filter((frame) => frame.item?.type === "function_call_output")
      .length,
    2,
  );
  assert.equal(
    h.writes.filter((frame) => frame.type === "response.create").length,
    0,
  );
  h.push({ type: "response.done", response: { id: "r" } });
  await flush();
  assert.equal(
    h.writes.filter((frame) => frame.type === "response.create").length,
    1,
  );
  h.push({ type: "response.created", response: { id: "r2" } });
  await flush();
  assert.equal(
    (h.transport as unknown as { createPending: boolean }).createPending,
    false,
  );
  h.push({
    type: "response.function_call_arguments.done",
    response_id: "r2",
    call_id: "c3",
    name: "read",
    arguments: "{}",
  });
  await flush();
  h.push({ type: "response.done", response: { id: "r2" } });
  await flush();
  assert.equal(
    h.writes.filter((frame) => frame.type === "response.create").length,
    2,
  );
  h.push({
    type: "response.function_call_arguments.done",
    response_id: "r",
    call_id: "c1",
    name: "read",
    arguments: "{}",
  });
  await flush();
  assert.equal(
    h.writes.filter((frame) => frame.type === "response.create").length,
    2,
  );
});

test("a cancelled turn does not send a late tool result or continuation", async (t) => {
  let toolStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    toolStarted = resolve;
  });
  let finishTool!: () => void;
  const held = new Promise<void>((resolve) => {
    finishTool = resolve;
  });
  const delayedTool = tool({
    name: "read",
    description: "Read a delayed fixture value",
    parameters: {
      type: "object",
      properties: {},
      required: [],
      additionalProperties: false,
    },
    execute: async () => {
      toolStarted();
      await held;
      return { value: 1 };
    },
  });
  const h = await fixture(t, createOpenAiRealtimeProtocol(), [delayedTool]);
  h.push({ type: "response.created", response: { id: "r" } });
  h.push({
    type: "response.function_call_arguments.done",
    response_id: "r",
    call_id: "c1",
    name: "read",
    arguments: "{}",
  });
  await started;

  h.transport.cancelResponse("r");
  finishTool();
  await flush();
  await flush();

  assert.equal(
    h.writes.filter((frame) => frame.item?.type === "function_call_output")
      .length,
    0,
  );
  assert.equal(
    h.writes.filter((frame) => frame.type === "response.create").length,
    0,
  );
});

test("cancellation during a tool-output write still suppresses continuation", async (t) => {
  let writeStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    writeStarted = resolve;
  });
  let releaseWrite!: () => void;
  const heldWrite = new Promise<void>((resolve) => {
    releaseWrite = resolve;
  });
  const h = await fixture(t, createOpenAiRealtimeProtocol(), [fixtureTool()]);
  h.setWrite(async (raw) => {
    if (
      typeof raw === "string" &&
      JSON.parse(raw).item?.type === "function_call_output"
    ) {
      writeStarted();
      await heldWrite;
    }
  });
  h.push({ type: "response.created", response: { id: "r" } });
  h.push({
    type: "response.function_call_arguments.done",
    response_id: "r",
    call_id: "c1",
    name: "read",
    arguments: "{}",
  });
  await started;

  h.transport.cancelResponse("r");
  releaseWrite();
  await flush();
  await flush();

  assert.equal(
    h.writes.filter((frame) => frame.type === "response.create").length,
    0,
  );
});

test("cancelling a continuation already in the write queue prevents its write", async (t) => {
  let holdStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    holdStarted = resolve;
  });
  let releaseHold!: () => void;
  const held = new Promise<void>((resolve) => {
    releaseHold = resolve;
  });
  const h = await fixture(t, createOpenAiRealtimeProtocol(), [fixtureTool()]);
  h.setWrite(async (raw) => {
    if (typeof raw === "string" && JSON.parse(raw).type === "hold") {
      holdStarted();
      await held;
    }
  });
  h.push({ type: "response.created", response: { id: "r" } });
  h.push({
    type: "response.function_call_arguments.done",
    response_id: "r",
    call_id: "c1",
    name: "read",
    arguments: "{}",
  });
  await flush();

  const blocker = h.transport.write({ type: "hold" });
  await started;
  h.push({ type: "response.done", response: { id: "r" } });
  await flush();
  assert.equal(
    (h.transport as unknown as { createPending: boolean }).createPending,
    true,
  );

  h.transport.cancelResponse("r");
  assert.equal(
    (h.transport as unknown as { createPending: boolean }).createPending,
    false,
  );
  releaseHold();
  await blocker;
  await h.transport.pendingWrites;
  await flush();

  assert.equal(
    (h.transport as unknown as { createPending: boolean }).createPending,
    false,
  );
  assert.equal(
    h.writes.filter((frame) => frame.type === "response.create").length,
    0,
  );
});

