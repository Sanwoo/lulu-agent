import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { codexDefinition } from "../../business/plugins/builtin/codex/plugin.js";
import { DualLoopAiBus } from "../../business/plugins/core/ai-bus.js";
import { PluginHost } from "../../business/plugins/core/host.js";

test("Codex plugin exposes codex_cloud_status in normal & check_only modes and enforces ERR_CODEX_CHECK_ONLY_DENIED", async (t) => {
  const tempCodexRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lulu-codex-test-"));
  t.after(() => {
    fs.rmSync(tempCodexRoot, { recursive: true, force: true });
  });

  const db = new DatabaseSync(":memory:");
  let lastCmdArgs: string[] = [];
  let cliMode: "ok" | "unauth" | "http404" = "ok";

  const codexDef = codexDefinition({
    directory: path.join(tempCodexRoot, "plugins", "codex"),
    runner: {
      run: (req) => {
        const id = randomUUID();
        if (req.args.includes("--version")) {
          return {
            id,
            cancel: () => {},
            promise: Promise.resolve({
              id,
              stage: req.stage,
              args: req.args,
              state: "exited",
              exitCode: 0,
              stdout: "codex-cli 0.2.0\n",
              stderr: "",
            }),
          };
        }
        if (req.operation === "read_credentials" || (req.args[0] === "login" && req.args[1] === "status")) {
          if (cliMode === "unauth") {
            return {
              id,
              cancel: () => {},
              promise: Promise.resolve({
                id,
                stage: req.stage,
                args: req.args,
                state: "execution_failed",
                exitCode: 1,
                stdout: "",
                stderr: "Not logged in",
                failure: { stage: req.stage, code: 1, reason: "Not logged in" },
              }),
            };
          }
          return {
            id,
            cancel: () => {},
            promise: Promise.resolve({
              id,
              stage: req.stage,
              args: req.args,
              state: "exited",
              exitCode: 0,
              stdout: "Logged in using ChatGPT\n",
              stderr: "",
            }),
          };
        }
        lastCmdArgs = [...req.args];
        if (cliMode === "http404") {
          return {
            id,
            cancel: () => {},
            promise: Promise.resolve({
              id,
              stage: req.stage,
              args: req.args,
              state: "execution_failed",
              exitCode: 1,
              stdout: "",
              stderr: "GET https://chatgpt.com/backend-api/wham/tasks/task_x failed: HTTP 404 Not Found",
              failure: {
                stage: req.stage,
                code: 1,
                reason: "GET https://chatgpt.com/backend-api/wham/tasks/task_x failed: HTTP 404 Not Found",
              },
            }),
          };
        }
        return {
          id,
          cancel: () => {},
          promise: Promise.resolve({
            id,
            stage: req.stage,
            args: req.args,
            state: "exited",
            exitCode: 0,
            stdout: `Task ${req.args.at(-1)}: completed (2 files changed)\n`,
            stderr: "",
          }),
        };
      },
      stop: async () => {},
    },
  });

  const host = new PluginHost(db, [codexDef], {});
  await host.startStartupPlugins();
  await host.setEnabled("codex", true);

  try {
    // 1. Normal mode: all 3 tools registered
    const normalContrib = host.contribution({
      taskId: "t_norm",
      workspaceRoot: "/workspace",
      approvalMode: "ask",
      commandTimeoutMs: 5000,
    });
    assert.deepEqual(
      normalContrib.tools.map((t) => t.name).sort(),
      ["codex_cloud", "codex_cloud_status", "codex_exec"],
    );

    // 2. check_only mode: ONLY codex_cloud_status registered
    const checkOnlyContrib = host.contribution({
      taskId: "t_check",
      workspaceRoot: "/workspace",
      approvalMode: "ask",
      commandTimeoutMs: 5000,
      scheduleExecutionPolicy: "check_only",
    });
    assert.deepEqual(
      checkOnlyContrib.tools.map((t) => t.name),
      ["codex_cloud_status"],
    );

    // 3. Execute codex_cloud_status with valid & invalid taskId
    const statusTool = checkOnlyContrib.tools[0]!;
    const okRes = await statusTool.execute(
      "call_1",
      { taskId: "task_cloud_1234" },
      new AbortController().signal,
    );
    assert.equal(Boolean((okRes as any).isError), false, JSON.stringify(okRes));
    assert.deepEqual(lastCmdArgs, ["cloud", "status", "--", "task_cloud_1234"]);
    assert.match((okRes.content[0] as { text: string }).text, /completed/);

    // Invalid taskId (non-matching characters) rejected cleanly
    const badRes = await statusTool.execute(
      "call_2",
      { taskId: "bad/task id" },
      new AbortController().signal,
    );
    assert.equal((badRes as any).isError, true);
    assert.equal((badRes.details as any).failure.code, "ERR_INVALID_ARGUMENT");

    // HTTP 404 failure preserves exact status code in details.failure
    cliMode = "http404";
    const err404Res = await statusTool.execute(
      "call_3",
      { taskId: "task_cloud_9999" },
      new AbortController().signal,
    );
    assert.equal((err404Res as any).isError, true);
    assert.equal((err404Res.details as any).failure.code, 404);
    cliMode = "ok";

    // Unauthenticated status failure returns structured details.failure
    cliMode = "unauth";
    await host.get("codex").auth?.refresh().catch(() => {});
    const unauthRes = await statusTool.execute(
      "call_4",
      { taskId: "task_cloud_9999" },
      new AbortController().signal,
    );
    assert.equal((unauthRes as any).isError, true);
    assert.equal((unauthRes.details as any).failure.stage, "codex.account");
    assert.ok((unauthRes.details as any).failure.code);

    // 4. DualLoopAiBus guards: check_only allows codex_cloud_status without ask, denies codex_exec/codex_cloud
    // Use host.ai directly since PluginHost creates its own DualLoopAiBus instance
    const statusGuard = await host.ai.evaluateToolCall({
      channel: "task",
      toolName: "codex_cloud_status",
      approvalMode: "ask",
      arguments: { taskId: "task_cloud_1234" },
      scheduleExecutionPolicy: "check_only",
    });
    assert.equal(statusGuard?.decision, "allow");

    for (const mutatingTool of ["codex_exec", "codex_cloud"]) {
      const denied = await host.ai.evaluateToolCall({
        channel: "task",
        toolName: mutatingTool,
        approvalMode: "ask",
        arguments: { prompt: "mutate" },
        scheduleExecutionPolicy: "check_only",
      });
      assert.equal(denied?.decision, "deny");
      assert.equal(denied?.stage, "codex.policy");
      assert.equal(denied?.code, "ERR_CODEX_CHECK_ONLY_DENIED");
    }
    void DualLoopAiBus;
  } finally {
    await host.close();
    db.close();
  }
});
