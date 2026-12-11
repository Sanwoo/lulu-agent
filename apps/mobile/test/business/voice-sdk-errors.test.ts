import assert from "node:assert/strict";
import { test } from "node:test";
import { createVoiceTools } from "../../business/voice/tools/index.js";
import { createOpenAiRealtimeProtocol } from "../../business/voice/protocol.js";
import { fixture, fixtureTool, flush } from "../helpers/voice-sdk.js";

test("SDK business-tool failure keeps the native stage, code and cause in its receipt", async (t) => {
  const tools = createVoiceTools(
    {
      pluginTools: [
        {
          name: "fixture_receipt_tool",
          description: "Fixture tool that fails in its native implementation",
          parametersJsonSchema: { type: "object", properties: {}, required: [] },
          execute: async () => {
            throw Object.assign(
              new Error("fixture-key native operation rejected", {
                cause: Object.assign(new Error("write busy"), { code: 17 }),
              }),
              { stage: "plugin.native_write", code: "NATIVE_WRITE_FAILED" },
            );
          },
        },
      ],
    },
    "fixture-key",
  );
  const h = await fixture(t, createOpenAiRealtimeProtocol(), tools);
  h.push({
    type: "response.function_call_arguments.done",
    response_id: "r",
    call_id: "plugin-c",
    name: "fixture_receipt_tool",
    arguments: "{}",
  });
  await flush();
  const output = h.writes.find(
    (frame) => frame.item?.type === "function_call_output",
  );
  const failure = JSON.parse(output.item.output).error;
  assert.equal(failure.stage, "plugin.native_write");
  assert.equal(failure.code, "NATIVE_WRITE_FAILED");
  assert.equal(failure.cause.code, 17);
  assert.equal(failure.cause.message, "write busy");
  assert.equal(
    failure.message,
    "[redacted] native operation rejected",
  );
  const toolRecord = h.records.find(
    (record) => record.name === "realtime.tool_call" && record.endedAt,
  );
  assert.match(JSON.stringify(toolRecord?.attributes), /NATIVE_WRITE_FAILED/);
});

test("a tool result survives a failed send and keeps the delivery error on its trace", async (t) => {
  const h = await fixture(t, createOpenAiRealtimeProtocol(), [fixtureTool()]);
  h.setWrite(async (raw) => {
    if (typeof raw === "string" && JSON.parse(raw).item?.type === "function_call_output") {
      throw Object.assign(new Error("socket write rejected"), { code: "EPIPE" });
    }
  });
  h.push({
    type: "response.function_call_arguments.done", response_id: "r", call_id: "c",
    name: "read", arguments: "{}",
  });
  await flush();
  h.session.close();
  await flush();
  const call = h.records.find(record => record.name === "realtime.tool_call" && record.endedAt !== undefined);
  assert.ok(call);
  assert.deepEqual(JSON.parse(String(call.attributes["langfuse.observation.output"])), { value: 1 });
  const failedDelivery = h.records.find(record => record.parentSpanId === call.spanId && record.endedAt !== undefined);
  assert.equal(failedDelivery?.attributes["langfuse.observation.metadata.failureStage"], "tool.output");
  assert.equal(failedDelivery?.attributes["langfuse.observation.metadata.errorCode"], "EPIPE");
  assert.match(String(failedDelivery?.attributes["langfuse.observation.status_message"]), /socket write rejected/);
});
