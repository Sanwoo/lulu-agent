import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createDoubaoDuplexV3Protocol,
  createMossLiveProtocol,
  createOpenAiRealtimeProtocol,
} from "../../business/voice/protocol.js";
import { flush, fixture } from "../helpers/voice-sdk.js";

test("SDK history keeps consecutive turns while both final transcriptions are late", async (t) => {
  const h = await fixture(t, createDoubaoDuplexV3Protocol());
  for (const id of ["u1", "u2"]) {
    h.push({ type: "input_audio_buffer.speech_started" });
    h.push({ type: "input_audio_buffer.speech_stopped", item_id: id });
    h.push({ type: "input_audio_buffer.committed", item_id: id });
  }
  h.push({
    type: "conversation.item.input_audio_transcription.completed",
    item_id: "u1",
    text: "第一个问题",
  });
  h.push({
    type: "conversation.item.input_audio_transcription.completed",
    item_id: "u2",
    text: "第二个问题",
  });
  await flush();
  const history = h.session.history.filter(
    (item) => item.type === "message" && item.role === "user",
  );
  assert.deepEqual(
    history.map(
      (item) =>
        item.type === "message" &&
        item.content.map((part) =>
          "transcript" in part ? part.transcript : "",
        ),
    ),
    [["第一个问题"], ["第二个问题"]],
  );
  assert.equal(h.errors.length, 0);
});

test("MOSS interruption replaces generated transcript with the provider's final heard text", async (t) => {
  const h = await fixture(t, createMossLiveProtocol());
  h.push({
    action: "output.transcript.updated",
    data: { run_id: "r", text: "太阳系以太阳为中心，有八颗行星。" },
  });
  h.push({
    action: "response.audio.stop",
    data: { run_id: "r", reason: "user_interrupt" },
  });
  h.push({
    action: "response.interrupted",
    data: { run_id: "r", text: "太阳系以太阳为中心", reason: "user_interrupt" },
  });
  await flush();
  const item = h.session.history[0];
  assert.equal(item.type, "message");
  if (item.type !== "message" || item.role !== "assistant")
    throw new Error("Missing assistant history");
  assert.equal(item.status, "incomplete");
  assert.equal(
    "transcript" in item.content[0] && item.content[0].transcript,
    "太阳系以太阳为中心",
  );
});

test("graceful close records a final playback write's original EPIPE failure", async (t) => {
  const h = await fixture(t, createOpenAiRealtimeProtocol());
  let reject!: (error: Error) => void;
  h.setWrite(
    () =>
      new Promise((_resolve, fail) => {
        reject = fail;
      }),
  );
  const write = h.transport.write({ type: "playback.final" });
  await flush();
  h.transport.shutdown("graceful");
  reject(
    Object.assign(new Error("native final write rejected"), { code: "EPIPE" }),
  );
  await assert.rejects(write, { code: "EPIPE" });
  await flush();
  const root = h.records.find(
    (item) => item.name === "voice.session" && item.endedAt,
  );
  assert.equal(root?.attributes["langfuse.observation.level"], "ERROR");
  assert.equal(
    root?.attributes["langfuse.observation.metadata.errorCode"],
    "EPIPE",
  );
  assert.equal(
    root?.attributes["langfuse.observation.metadata.failureStage"],
    "websocket.write",
  );
});
