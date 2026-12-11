import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { AgentExecutionError } from "../src/agent/executor.js";
import { PiAgentExecutor } from "../src/agent/core/pi-executor.js";

test("the step budget stops the turn with agent.budget before another model request", async () => {
  const root = mkdtempSync(join(tmpdir(), "lulu-step-budget-"));
  const faux = fauxProvider(), models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall("echo", {}), { stopReason: "toolUse" }),
    fauxAssistantMessage("the budget should stop the turn before this request"),
  ]);
  const executor = new PiAgentExecutor({
    stateDirectory: join(root, "state"),
    workspaceRoot: join(root, "workspace"),
    modelSpec: faux.getModel(),
    modelsRegistry: models,
    streamFn: models.streamSimple.bind(models),
    maxSteps: 1,
    customTools: [{
      name: "echo",
      label: "Echo",
      description: "Return a fixed result",
      parameters: { type: "object", properties: {} },
      execute: async () => ({ content: [{ type: "text", text: "ok" }], details: {} }),
    }],
  });
  try {
    await assert.rejects(executor.run("loop", { taskId: "step-budget" }), (error: unknown) => {
      assert.ok(error instanceof AgentExecutionError);
      assert.equal(error.failure?.stage, "agent.budget");
      assert.equal(error.failure?.code, "ERR_AGENT_STEP_BUDGET_EXCEEDED");
      return true;
    });
    const task = executor.getTask("step-budget");
    assert.equal(task?.state, "cancelled");
    assert.equal(task?.failure?.stage, "agent.budget");
    assert.equal(task?.failure?.code, "ERR_AGENT_STEP_BUDGET_EXCEEDED");
    assert.equal(task?.runtimeExited, true);
    assert.equal(task?.result?.runtimeExited, true);
    assert.equal(task?.result?.finishReason, "cancelled");
    assert.equal(task?.result?.failure?.code, "ERR_AGENT_STEP_BUDGET_EXCEEDED");
  } finally {
    await executor.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("the tool budget stops the next call and reports a confirmed runtime exit", async () => {
  const root = mkdtempSync(join(tmpdir(), "lulu-tool-budget-"));
  const faux = fauxProvider(), models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall("echo", { call: 1 }), { stopReason: "toolUse" }),
    fauxAssistantMessage(fauxToolCall("echo", { call: 2 }), { stopReason: "toolUse" }),
    fauxAssistantMessage("the tool budget should stop this request"),
  ]);
  const executor = new PiAgentExecutor({
    stateDirectory: join(root, "state"),
    workspaceRoot: join(root, "workspace"),
    modelSpec: faux.getModel(),
    modelsRegistry: models,
    streamFn: models.streamSimple.bind(models),
    maxToolCalls: 1,
    customTools: [{
      name: "echo",
      label: "Echo",
      description: "Return a fixed result",
      parameters: { type: "object", properties: { call: { type: "number" } } },
      execute: async () => ({ content: [{ type: "text", text: "ok" }], details: {} }),
    }],
  });
  try {
    await assert.rejects(executor.run("loop", { taskId: "tool-budget" }), (error: unknown) => {
      assert.ok(error instanceof AgentExecutionError);
      assert.equal(error.failure?.stage, "agent.budget");
      assert.equal(error.failure?.code, "ERR_AGENT_TOOL_BUDGET_EXCEEDED");
      return true;
    });
    const task = executor.getTask("tool-budget");
    assert.equal(task?.state, "cancelled");
    assert.equal(task?.failure?.stage, "agent.budget");
    assert.equal(task?.failure?.code, "ERR_AGENT_TOOL_BUDGET_EXCEEDED");
    assert.equal(task?.runtimeExited, true);
    assert.equal(task?.result?.runtimeExited, true);
    assert.equal(task?.result?.finishReason, "cancelled");
    assert.equal(task?.result?.toolCallsCount, 2);
  } finally {
    await executor.close();
    rmSync(root, { recursive: true, force: true });
  }
});
