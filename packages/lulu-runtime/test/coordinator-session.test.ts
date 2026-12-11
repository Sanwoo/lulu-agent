import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
} from "@earendil-works/pi-ai";
import { CoordinatorSession } from "../src/agent/core/coordinator-session.js";

function createCoordinator(root: string) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const coordinator = new CoordinatorSession({
    stateDirectory: root,
    modelSpec: faux.getModel(),
    modelsRegistry: models,
    streamFn: models.streamSimple.bind(models),
  });
  return { faux, coordinator };
}

test("coordinator keeps in-process context and processes queued inputs in order", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "lulu-coordinator-"));
  const { faux, coordinator } = createCoordinator(root);
  t.after(() => {
    coordinator.close();
    rmSync(root, { recursive: true, force: true });
  });

  let secondTurnMessages: Array<{ role: string; text: string }> = [];
  const textOf = (message: { content: unknown }) =>
    typeof message.content === "string"
      ? message.content
      : Array.isArray(message.content)
        ? message.content
            .filter((block: any) => block.type === "text")
            .map((block: any) => block.text)
            .join("\n")
        : "";

  faux.setResponses([
    fauxAssistantMessage("我记住了：下午出发。"),
    (context: any) => {
      // 第二输入在第一轮完成前排队，能读到首轮用户消息才说明队列串行且上下文连续。
      secondTurnMessages = context.messages
        .filter((message: any) => message.role !== "system")
        .map((message: any) => ({ role: message.role, text: textOf(message) }));
      return fauxAssistantMessage("你下午出发。");
    },
  ]);

  const first = coordinator.submit("我下午出发");
  const second = coordinator.submit("我什么时候出发");
  assert.equal(await first, "我记住了：下午出发。");
  assert.equal(await second, "你下午出发。");

  assert.ok(
    secondTurnMessages.some(
      (message) => message.role === "user" && message.text === "我下午出发",
    ),
    "second turn must contain the first user message",
  );
  assert.ok(
    secondTurnMessages.some(
      (message) => message.role === "assistant" && message.text === "我记住了：下午出发。",
    ),
    "second turn must contain the first assistant answer",
  );

  await assert.rejects(coordinator.submit("   "), {
    code: "ERR_COORDINATOR_INVALID_INPUT",
  });
});

test("coordinator surfaces a failed model turn instead of returning partial text", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "lulu-coordinator-failure-"));
  const { faux, coordinator } = createCoordinator(root);
  t.after(() => {
    coordinator.close();
    rmSync(root, { recursive: true, force: true });
  });

  faux.setResponses([
    fauxAssistantMessage("partial answer", {
      stopReason: "error",
      errorMessage: "provider exploded",
    }),
  ]);

  await assert.rejects(coordinator.submit("试一下"), (error: any) => {
    assert.equal(error.stage, "coordinator.model");
    assert.equal(error.code, "ERR_COORDINATOR_MODEL_FAILED");
    assert.match(error.message, /provider exploded/);
    return true;
  });
});

test("coordinator rejects in-flight and queued turns after close", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "lulu-coordinator-close-"));
  const { faux, coordinator } = createCoordinator(root);
  t.after(() => rmSync(root, { recursive: true, force: true }));

  faux.setResponses([fauxAssistantMessage("第一个回答"), fauxAssistantMessage("第二个回答")]);

  const first = coordinator.submit("第一个问题");
  const second = coordinator.submit("第二个问题");
  const firstRejected = assert.rejects(first, { code: "ERR_COORDINATOR_CLOSED" });
  const secondRejected = assert.rejects(second, { code: "ERR_COORDINATOR_CLOSED" });
  // 此时第一轮可能仍在启动会话，第二轮一定还在队列中。
  coordinator.close();

  await firstRejected;
  await secondRejected;
  await assert.rejects(coordinator.submit("关闭后还能输入吗"), {
    code: "ERR_COORDINATOR_CLOSED",
  });
});
