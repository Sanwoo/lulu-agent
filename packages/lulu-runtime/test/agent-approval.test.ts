import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels, fauxProvider, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { AgentExecutionError, type AgentStepEvent, type AgentTaskState } from "../src/agent/executor.js";
import { PiAgentExecutor } from "../src/agent/core/pi-executor.js";

test("additional tool rules drive the existing approval interaction before execution", async () => {
  for (const outcome of ["allowed-once", "rejected", "cancelled"] as const) {
    const root = mkdtempSync(join(tmpdir(), "lulu-agent-approval-"));
    const faux = fauxProvider(), models = createModels();
    models.setProvider(faux.provider);
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall("publish", { target: "draft" }), { stopReason: "toolUse" }),
      fauxAssistantMessage("Finished"),
    ]);
    let executed = false;
    let approvalEvent: AgentStepEvent | undefined;
    let approvalState: AgentTaskState | undefined;
    let executedWhenAsked: boolean | undefined;
    const executor = new PiAgentExecutor({
      stateDirectory: join(root, "state"), workspaceRoot: join(root, "workspace"),
      modelSpec: faux.getModel(), modelsRegistry: models, streamFn: models.streamSimple.bind(models),
      additionalTools: [{
        name: "publish", label: "Publish", description: "Publish a draft",
        parameters: { type: "object", properties: { target: { type: "string" } } },
        async execute() {
          executed = true;
          return { content: [{ type: "text", text: "published" }], details: {} };
        },
      }],
      toolApprovalRules: { publish: ({ arguments: args }) => ({ operation: "publish", target: args.target }) },
    });
    try {
      const result = await executor.run("publish", { onStep(event) {
        if (event.interaction?.kind !== "approval") return;
        approvalEvent = event;
        approvalState = executor.getTask(event.taskId!)?.state;
        executedWhenAsked = executed;
        executor.respond(event.taskId!, event.interaction.id, { outcome });
      }});
      assert.ok(approvalEvent?.interaction);
      assert.equal(executedWhenAsked, false);
      assert.equal(approvalState, "awaiting_approval");
      assert.equal(typeof approvalEvent.interaction.details.callId, "string");
      assert.deepEqual(approvalEvent.interaction.details, {
        callId: approvalEvent.interaction.details.callId, toolName: "publish", sessionId: result.sessionId,
        operation: "publish", target: "draft",
      });
      assert.equal(executed, outcome === "allowed-once");
      assert.equal(executor.getTask(result.taskId)?.interaction, undefined);
    } finally {
      await executor.close();
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("cancellation and deadline clear a pending approval with their originating failure", async () => {
  for (const trigger of ["cancel", "deadline"] as const) {
    const root = mkdtempSync(join(tmpdir(), `lulu-approval-${trigger}-`));
    const faux = fauxProvider(), models = createModels();
    models.setProvider(faux.provider);
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall("publish", { target: "draft" }), { stopReason: "toolUse" }),
    ]);
    const approval = Promise.withResolvers<void>();
    let executed = false;
    const executor = new PiAgentExecutor({
      stateDirectory: join(root, "state"), workspaceRoot: join(root, "workspace"),
      modelSpec: faux.getModel(), modelsRegistry: models, streamFn: models.streamSimple.bind(models),
      deadlineMs: trigger === "deadline" ? 250 : 180_000,
      stopGraceMs: 100,
      additionalTools: [{
        name: "publish", label: "Publish", description: "Publish a draft",
        parameters: { type: "object", properties: { target: { type: "string" } } },
        async execute() {
          executed = true;
          return { content: [{ type: "text", text: "published" }], details: {} };
        },
      }],
      toolApprovalRules: { publish: ({ arguments: args }) => ({ operation: "publish", target: args.target }) },
    });
    try {
      const taskId = `approval-${trigger}`;
      const run = executor.run("publish", {
        taskId,
        onStep(event) {
          if (event.interaction?.kind === "approval") approval.resolve();
        },
      });
      const rejected = assert.rejects(run, (error: unknown) => {
        assert.ok(error instanceof AgentExecutionError);
        assert.equal(error.failure?.stage, trigger === "cancel" ? "agent.cancel" : "agent.deadline");
        assert.equal(
          error.failure?.code,
          trigger === "cancel" ? "ERR_AGENT_CANCELLED" : "ERR_AGENT_DEADLINE_EXCEEDED",
        );
        return true;
      });
      await approval.promise;
      if (trigger === "cancel") {
        assert.deepEqual(await executor.cancel(taskId), {
          state: "cancelled",
          runtimeExited: true,
          confirmed: true,
        });
      }
      await rejected;

      const task = executor.getTask(taskId);
      assert.equal(executed, false);
      assert.equal(task?.state, "cancelled");
      assert.equal(task?.interaction, undefined);
      assert.equal(task?.runtimeExited, true);
      assert.equal(task?.failure?.stage, trigger === "cancel" ? "agent.cancel" : "agent.deadline");
      assert.equal(task?.result?.runtimeExited, true);
      assert.equal(task?.result?.finishReason, "cancelled");
    } finally {
      await executor.close();
      rmSync(root, { recursive: true, force: true });
    }
  }
});
