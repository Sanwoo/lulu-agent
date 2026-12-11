import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { ScheduleEngine, ScheduleError } from "@lulu/runtime/schedule";
import { SqliteRuntimeStore } from "@lulu/runtime/storage";
import { createScheduleTools } from "../../business/schedule/tools.js";

test("Pi schedule tools auto-bind session/task and enforce check_only restrictions", async () => {
  const db = new DatabaseSync(":memory:");
  const store = new SqliteRuntimeStore(db);
  const engine = new ScheduleEngine({
    store,
    getExecutor: () => undefined,
  });

  try {
    let mutated = 0;
    const interactiveTools = createScheduleTools({
      engine,
      sourceSessionId: "sess_fg_1",
      sourceTaskId: "task_fg_1",
      checkOnly: false,
      onMutated: () => {
        mutated++;
      },
    });
    assert.deepEqual(
      interactiveTools.map((t) => t.name),
      ["manage_schedule", "manage_quiet_hours"],
    );

    const manageSchedule = interactiveTools[0]!;
    const createRes = await manageSchedule.execute(
      "call_create",
      {
        action: "create",
        title: "Watch PR",
        prompt: "Check PR #12",
        origin: "agent_inferred",
        executionPolicy: "check_only",
        triggerKind: "interval",
        everySeconds: 120,
      },
      new AbortController().signal,
    );
    assert.equal((createRes as any).isError, undefined);
    assert.equal((createRes.details as any).rule.sourceSessionId, "sess_fg_1");
    assert.equal((createRes.details as any).rule.sourceTaskId, "task_fg_1");
    assert.equal(mutated, 1);

    const checkOnlyTools = createScheduleTools({
      engine,
      sourceSessionId: "sess_sched_1",
      sourceTaskId: "task_sched_1",
      checkOnly: true,
    });
    assert.deepEqual(
      checkOnlyTools.map((t) => t.name),
      ["manage_schedule"],
    );
    const listOnly = await checkOnlyTools[0]!.execute(
      "call_list",
      { action: "list" },
      new AbortController().signal,
    );
    assert.equal((listOnly.details as any).count, 1);

    const deniedCreate = await checkOnlyTools[0]!.execute(
      "call_create_denied",
      {
        action: "create",
        title: "No",
        prompt: "No",
        triggerKind: "interval",
        everySeconds: 120,
      },
      new AbortController().signal,
    );
    assert.equal((deniedCreate as any).isError, true);
    assert.equal((deniedCreate.details as any).failure.code, "ERR_SCHEDULE_CHECK_ONLY_TOOL_DENIED");
    assert.ok(ScheduleError);
  } finally {
    await engine.close();
    store.close();
  }
});
