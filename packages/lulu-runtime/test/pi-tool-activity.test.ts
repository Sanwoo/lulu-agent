import test from "node:test";
import assert from "node:assert/strict";
import type { AgentFailureInfo, AgentStepEvent } from "../src/agent/executor.js";
import type { LangfuseTracer, Observation, ObservationAttributes, TraceContext } from "../src/telemetry/langfuse.js";
import { PiToolActivityLedger } from "../src/agent/core/pi-tool-activity.js";

function fixture(options: { maxToolCalls?: number; tracer?: LangfuseTracer } = {}) {
  const events: Array<Omit<AgentStepEvent, "taskId" | "sessionId">> = [];
  const failures: AgentFailureInfo[] = [];
  let step = 3;
  let stopped = false;
  const ledger = new PiToolActivityLedger({
    workspaceRoot: "/tmp/lulu-tools",
    startedAt: Date.now(),
    maxToolCalls: options.maxToolCalls ?? 32,
    tracer: options.tracer,
    getTraceContext: () => undefined,
    getStep: () => step,
    emit: (event) => events.push(event),
    isStopped: () => stopped,
    requestFailure: (failure) => failures.push(failure),
    sanitize: (message) => message.replaceAll("secret", "[redacted]"),
  });
  return {
    ledger,
    events,
    failures,
    setStep(value: number) {
      step = value;
    },
    stop() {
      stopped = true;
    },
  };
}

test("tool budget allows the boundary call and fails the next one after opening its span", () => {
  const started: string[] = [];
  const tracer: LangfuseTracer = {
    enabled: true,
    start(name) {
      started.push(name);
      return { context: { traceId: "t", traceName: "n" }, spanId: "s", end() {} };
    },
    registerSecret() {},
    async flush() {},
    async shutdown() {},
  };
  const f = fixture({ maxToolCalls: 2, tracer });

  f.ledger.begin("a", "read", {});
  f.ledger.begin("b", "read", {});
  f.ledger.begin("c", "read", {});

  assert.equal(f.ledger.toolCallsCount, 3);
  assert.equal(started.length, 3);
  assert.deepEqual(f.events.map((event) => event.phase), ["tool_start", "tool_start"]);
  assert.deepEqual(f.failures, [{
    stage: "agent.budget",
    code: "ERR_AGENT_TOOL_BUDGET_EXCEEDED",
    reason: "Agent tool budget exceeded",
  }]);
});

test("interleaved tool calls keep their start and end order", () => {
  const f = fixture();
  f.ledger.begin("a", "read", {});
  f.setStep(4);
  f.ledger.begin("b", "bash", { command: "ls" });
  f.ledger.end("b", "bash", { content: "ok" });
  f.ledger.end("a", "read", { content: "ok" });

  assert.deepEqual(
    f.events.map((event) => `${event.phase}:${event.toolName}:${event.step}`),
    ["tool_start:read:3", "tool_start:bash:4", "tool_end:bash:4", "tool_end:read:4"],
  );
  assert.equal(f.ledger.successfulToolCalls, 2);
});

test("blocked tool failures are recorded with secrets removed", () => {
  const f = fixture();
  f.ledger.block({
    callId: "a",
    toolName: "write",
    stage: "plugin.policy",
    code: "ERR_PLUGIN_DENIED",
    reason: "denied for secret tenant",
  });
  f.ledger.end("a", "write", { content: "blocked" }, true);

  assert.deepEqual(f.ledger.toolFailures, [{
    callId: "a",
    toolName: "write",
    stage: "plugin.policy",
    code: "ERR_PLUGIN_DENIED",
    reason: "denied for [redacted] tenant",
  }]);
  assert.equal(f.ledger.successfulToolCalls, 0);
});

test("a failed tool is marked recovered only after the same tool succeeds", () => {
  const f = fixture();
  f.ledger.end("a", "bash", {
    content: "failed",
    details: { failure: { stage: "shell.exec", code: "ERR_SHELL_EXIT", reason: "exit 1" } },
  }, true);
  f.ledger.end("b", "read", {
    content: "failed",
    details: { failure: { stage: "tool.read", reason: "missing" } },
  }, true);
  f.ledger.end("c", "bash", { content: "ok" });

  assert.equal(f.ledger.toolFailures[0]?.toolName, "bash");
  assert.equal(f.ledger.toolFailures[0]?.recovered, true);
  assert.equal(f.ledger.toolFailures[1]?.toolName, "read");
  assert.equal(f.ledger.toolFailures[1]?.recovered, undefined);
  assert.deepEqual(f.ledger.toolFailures[0], {
    callId: "a",
    toolName: "bash",
    stage: "shell.exec",
    code: "ERR_SHELL_EXIT",
    reason: "exit 1",
    recovered: true,
  });
  // 一次失败 + 一次失败 + 一次成功：只有成功的那次计入动作证据。
  assert.equal(f.ledger.successfulToolCalls, 1);
});

test("structured tool failure details keep the underlying stage and code", () => {
  const f = fixture();
  f.ledger.begin("camera-1", "capture_home_camera", {});
  f.ledger.end("camera-1", "capture_home_camera", {
    content: [{ type: "text", text: JSON.stringify({ failure: {
      stage: "camera.miot",
      code: "ERR_MIOT_CAMERA_OFF",
      reason: "miot_camera_off",
    } }) }],
    details: { failure: {
      stage: "camera.miot",
      code: "ERR_MIOT_CAMERA_OFF",
      reason: "miot_camera_off",
    } },
    isError: true,
  });
  assert.deepEqual(f.ledger.toolFailures, [{
    callId: "camera-1",
    toolName: "capture_home_camera",
    stage: "camera.miot",
    code: "ERR_MIOT_CAMERA_OFF",
    reason: "miot_camera_off",
  }]);
});

test("an unverified home receipt is a failed tool call, not acted evidence", () => {
  const f = fixture();
  f.ledger.end("home-1", "control_home_device", {
    content: [{ type: "text", text: JSON.stringify({ receipt: { status: "unverified" } }) }],
    details: { value: { receipt: {
      status: "unverified",
      reason_code: "ha_http_503",
      diagnostics: { stage: "readback", write_acknowledged: true,
        error: { code: "ha_http_503", message: "home state readback failed" } },
    } } },
  });

  assert.deepEqual(f.ledger.toolFailures, [{
    callId: "home-1",
    toolName: "control_home_device",
    stage: "readback",
    code: "ha_http_503",
    reason: "home state readback failed",
  }]);
  assert.equal(f.ledger.successfulToolCalls, 0);
});

test("a verified home receipt still counts as a successful tool call", () => {
  const f = fixture();
  f.ledger.end("home-2", "control_home_device", { details: { value: { receipt: { status: "verified" } } } });
  assert.deepEqual(f.ledger.toolFailures, []);
  assert.equal(f.ledger.successfulToolCalls, 1);
});

test("closeOpenSpans ends each open observation once", () => {
  const ends: Array<ObservationAttributes | undefined> = [];
  const tracer: LangfuseTracer = {
    enabled: true,
    start() {
      const observation: Observation = {
        context: { traceId: "t", traceName: "n" } satisfies TraceContext,
        spanId: "s",
        end(attributes) {
          ends.push(attributes);
        },
      };
      return observation;
    },
    registerSecret() {},
    async flush() {},
    async shutdown() {},
  };
  const f = fixture({ tracer });
  f.ledger.begin("a", "read", {});
  f.ledger.closeOpenSpans();
  f.ledger.end("a", "read", { content: "late" });

  assert.equal(ends.length, 1);
  assert.deepEqual(ends[0], { "langfuse.observation.level": "ERROR" });
});

test("a late tool result after cancellation records evidence without a false tool_end", () => {
  const f = fixture();
  f.ledger.begin("a", "bash", {});
  f.stop();
  f.ledger.end("a", "bash", {
    content: "late",
    details: { error: { code: "ERR_LATE", reason: "late failure" } },
  }, true);

  assert.deepEqual(f.events.map((event) => event.phase), ["tool_start"]);
  assert.deepEqual(f.ledger.toolFailures, [{
    callId: "a",
    toolName: "bash",
    stage: "tool.bash",
    code: "ERR_LATE",
    reason: "late failure",
  }]);
  assert.equal(f.ledger.successfulToolCalls, 0);
});

test("a hosted web search failure uses the same failure evidence path", () => {
  const f = fixture();
  f.ledger.begin("search-1", "web_search", { type: "provider_hosted" });
  f.ledger.end("search-1", "web_search", {
    content: "request failed",
    details: { error: { code: "ERR_WEB_SEARCH", reason: "provider rejected secret" } },
  }, true);

  assert.deepEqual(f.ledger.toolFailures, [{
    callId: "search-1",
    toolName: "web_search",
    stage: "tool.web_search",
    code: "ERR_WEB_SEARCH",
    reason: "provider rejected [redacted]",
  }]);
});
