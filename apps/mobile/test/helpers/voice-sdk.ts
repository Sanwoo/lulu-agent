import type { TestContext } from "node:test";
import { RealtimeAgent, RealtimeSession, tool } from "@openai/agents-realtime";
import { NativeRealtimeTransport } from "../../business/voice/sdk-transport.js";
import type { RealtimeProtocolAdapter } from "../../business/voice/protocol.js";
import { createLangfuseTracer, type TraceObservation } from "@lulu/runtime/telemetry";

export const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
export async function fixture(
  t: TestContext,
  protocol: RealtimeProtocolAdapter,
  tools: ReturnType<typeof tool>[] = [],
) {
  const writes: any[] = [],
    records: TraceObservation[] = [];
  const queue: string[] = [];
  let reader: ((event: string | null) => void) | undefined;
  let writeImpl = async (_value: string | Uint8Array) => {};
  const transport = new NativeRealtimeTransport({
    protocol,
    voiceId: "test",
    purpose: "conversation",
    sessionId: "sdk-test",
    fromWakeWord: false,
    tracer: createLangfuseTracer({
      onObservation: (item) => records.push(item),
    }),
    connect: async () => ({
      read: () =>
        queue.length
          ? Promise.resolve(queue.shift()!)
          : new Promise((resolve) => {
              reader = resolve;
            }),
      write: async (value) => {
        if (typeof value === "string") writes.push(JSON.parse(value));
        await writeImpl(value);
      },
      close: async () => {
        reader?.(null);
      },
    }),
    stage: () => {},
    onEvent: async () => true,
    onInterrupt: () => {},
    onMute: () => {},
  });
  const session = new RealtimeSession(
    new RealtimeAgent({ name: "LULU test", tools }),
    { transport, tracingDisabled: true },
  );
  const errors: unknown[] = [];
  session.on("error", (event) => errors.push(event.error));
  await session.connect({ apiKey: "fixture-key" });
  t.after(() => session.close());
  const push = (event: unknown) => {
    const raw = JSON.stringify(event);
    if (reader) {
      const resolve = reader;
      reader = undefined;
      resolve(raw);
    } else queue.push(raw);
  };
  return {
    session,
    transport,
    writes,
    records,
    errors,
    push,
    setWrite: (fn: typeof writeImpl) => {
      writeImpl = fn;
    },
  };
}

export function fixtureTool() {
  return tool({
    name: "read",
    description: "Read a fixture value",
    parameters: {
      type: "object",
      properties: {},
      required: [],
      additionalProperties: false,
    },
    execute: async () => ({ value: 1 }),
  });
}

export const mossTool = (
  h: Awaited<ReturnType<typeof fixture>>,
  runId: string,
  callId: string,
) => ({
  open: () =>
    h.push({
      action: "response.function_call_arguments.done",
      data: { run_id: runId, call_id: callId, name: "read", arguments: "{}" },
    }),
  close: () =>
    h.push({
      action: "response.done",
      data: {
        run_id: runId,
        response: {
          id: runId,
          output: [
            { type: "function_call", call_id: callId, name: "read", arguments: "{}" },
          ],
        },
      },
    }),
  confirm: () =>
    h.push({
      action: "conversation.item.created",
      data: { item: { type: "function_call_output", call_id: callId } },
    }),
});

export const mossTurn = (h: Awaited<ReturnType<typeof fixture>>, turnId: string) =>
  h.push({
    action: "input.transcript.done",
    data: { text: "请执行这个操作", turn: turnId },
  });
