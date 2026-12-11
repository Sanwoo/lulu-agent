import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  type AssistantMessage,
} from "@earendil-works/pi-ai";
import type { AgentStepEvent, AgentTask } from "../src/agent/executor.js";
import { PiRunLifecycle } from "../src/agent/core/pi-run-lifecycle.js";
import { PiTurnSession } from "../src/agent/core/pi-turn-session.js";
import { PiToolActivityLedger } from "../src/agent/core/pi-tool-activity.js";

async function runTurn(response: AssistantMessage) {
  const root = mkdtempSync(join(tmpdir(), "lulu-turn-session-"));
  const workspaceRoot = join(root, "workspace");
  const stateDirectory = join(root, "state");
  const sessionsDirectory = join(stateDirectory, "sessions");
  mkdirSync(workspaceRoot, { recursive: true });
  mkdirSync(sessionsDirectory, { recursive: true });

  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses([response]);

  const task: AgentTask = {
    id: "turn-task",
    sessionId: "turn-session",
    workspaceRoot,
    prompt: "Turn prompt",
    state: "queued",
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
    steps: [],
  };
  const events: Array<Omit<AgentStepEvent, "taskId" | "sessionId">> = [];
  const lifecycle = new PiRunLifecycle({
    task,
    stopGraceMs: 100,
    updateTask: () => {},
    cancelPendingInteractions: () => {},
    sanitize: (message) => message,
  });
  let turn!: PiTurnSession;
  const ledger = new PiToolActivityLedger({
    workspaceRoot,
    startedAt: Date.now(),
    maxToolCalls: 8,
    getTraceContext: () => undefined,
    getStep: () => turn.step,
    emit: (event) => events.push(event),
    isStopped: () => lifecycle.isStopped,
    requestFailure: () => {},
    sanitize: (message) => message,
  });
  turn = new PiTurnSession({
    task,
    prompt: task.prompt,
    options: {},
    config: {
      modelSpec: faux.getModel(),
      modelsRegistry: models,
      streamFn: models.streamSimple.bind(models),
      settings: { retry: { enabled: false } },
    },
    sessionsDirectory,
    approvalPolicy: () => undefined,
    isExecutorClosed: () => false,
    lifecycle,
    ledger,
    onGeneration: () => {},
    emit: (event) => events.push(event),
    waitForInteraction: async () => ({ cancelled: true }),
  });
  lifecycle.begin(undefined, 2_000);

  try {
    return await turn.run(undefined);
  } finally {
    lifecycle.settleStartup();
    await lifecycle.settleRuntimeExit(1_000);
    lifecycle.dispose();
    rmSync(root, { recursive: true, force: true });
  }
}

test("PiTurnSession returns semantic completion text and finish reason", async () => {
  const result = await runTurn(fauxAssistantMessage("Semantic answer"));

  assert.deepEqual(result, {
    status: "completed",
    answer: "Semantic answer",
    finishReason: "completed",
    step: 1,
  });
});

test("PiTurnSession maps an empty terminal response to ERR_AGENT_EMPTY_RESPONSE", async () => {
  const result = await runTurn(fauxAssistantMessage(""));

  assert.equal(result.status, "failed");
  assert.equal(result.failure.stage, "agent.model");
  assert.equal(result.failure.code, "ERR_AGENT_EMPTY_RESPONSE");
  assert.equal(result.failure.reason, "stop");
});

test("PiTurnSession maps an aborted response to ERR_AGENT_CANCELLED", async () => {
  const result = await runTurn(
    fauxAssistantMessage("Partial answer", { stopReason: "aborted" }),
  );

  assert.equal(result.status, "failed");
  assert.equal(result.answer, "Partial answer");
  assert.equal(result.failure.stage, "agent.model");
  assert.equal(result.failure.code, "ERR_AGENT_CANCELLED");
  assert.equal(result.failure.reason, "aborted");
});

test("PiTurnSession maps a terminal model error with its native code", async () => {
  const result = await runTurn(
    fauxAssistantMessage("", {
      stopReason: "error",
      errorMessage: "429 rate limit: provider busy",
    }),
  );

  assert.equal(result.status, "failed");
  assert.equal(result.failure.stage, "agent.model");
  assert.equal(result.failure.code, 429);
  assert.equal(result.failure.reason, "429 rate limit: provider busy");
});
