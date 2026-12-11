import test from "node:test";
import assert from "node:assert/strict";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type { AgentTask } from "../src/agent/executor.js";
import { PiRunLifecycle } from "../src/agent/core/pi-run-lifecycle.js";

function makeTask(): AgentTask {
  return {
    id: "task-1",
    sessionId: "session-1",
    workspaceRoot: "/tmp/lulu-lifecycle",
    prompt: "run",
    state: "running",
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
    steps: [],
  };
}

function fakeSession(options: {
  abort?: () => Promise<void>;
  emit?: () => Promise<void>;
  flush?: () => Promise<void>;
  drainErrors?: () => Array<{ scope: string; path?: string; error: Error }>;
} = {}) {
  const calls = { abort: 0, emit: 0, dispose: 0, flush: 0 };
  const session = {
    abort: async () => {
      calls.abort++;
      await options.abort?.();
    },
    extensionRunner: {
      emit: async () => {
        calls.emit++;
        await options.emit?.();
      },
    },
    dispose: () => {
      calls.dispose++;
    },
    settingsManager: {
      flush: async () => {
        calls.flush++;
        await options.flush?.();
      },
      drainErrors: () => options.drainErrors?.() ?? [],
    },
  } as unknown as AgentSession;
  return { session, calls };
}

function fixture(stopGraceMs = 15) {
  const task = makeTask();
  const updates: string[] = [];
  let cancelledInteractions = 0;
  const lifecycle = new PiRunLifecycle({
    task,
    stopGraceMs,
    updateTask: () => updates.push(task.state),
    cancelPendingInteractions: () => {
      cancelledInteractions++;
    },
    sanitize: (message) => message.replaceAll("secret", "[redacted]"),
  });
  return {
    task,
    updates,
    lifecycle,
    get cancelledInteractions() {
      return cancelledInteractions;
    },
  };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

test("cancel before startup settles is unconfirmed with an explicit failure", async () => {
  const f = fixture(10);
  f.lifecycle.begin(undefined, 2_000);
  const stop = await f.lifecycle.cancel();

  assert.deepEqual(stop, { state: "unknown", runtimeExited: false, confirmed: false });
  assert.equal(f.task.state, "unknown");
  assert.match(f.task.error ?? "", /stop exceeded 10 ms/);
  assert.equal(f.lifecycle.failure?.stage, "agent.shutdown");
  assert.equal(f.lifecycle.failure?.code, "ERR_AGENT_STOP_UNCONFIRMED");
  assert.equal(f.cancelledInteractions, 1);
  f.lifecycle.dispose();
});

test("cancellation during startup waits for the session and skips extension shutdown", async () => {
  const f = fixture(50);
  const fake = fakeSession();
  f.lifecycle.begin(undefined, 2_000);
  const stop = f.lifecycle.cancel();
  f.lifecycle.attachSession(fake.session);
  f.lifecycle.settleStartup();

  assert.deepEqual(await stop, { state: "cancelled", runtimeExited: true, confirmed: true });
  assert.deepEqual(fake.calls, { abort: 1, emit: 0, dispose: 1, flush: 1 });
  assert.equal(f.task.runtimeExited, true);
  f.lifecycle.dispose();
});

test("lifecycle owns active turn and interaction state transitions", () => {
  const f = fixture();

  f.lifecycle.startTurn();
  assert.equal(f.task.state, "running");

  f.lifecycle.awaitInteraction("approval");
  assert.equal(f.task.state, "awaiting_approval");

  f.lifecycle.resumeAfterInteraction();
  assert.equal(f.task.state, "running");

  f.lifecycle.awaitInteraction("question");
  assert.equal(f.task.state, "awaiting_input");

  f.lifecycle.resumeAfterInteraction();
  f.lifecycle.complete("acted");
  assert.equal(f.task.state, "succeeded");
  assert.equal(f.task.runtimeExited, true);
  f.lifecycle.dispose();
});

test("normal completion distinguishes action receipts from text-only answers", () => {
  const answered = fixture();
  answered.lifecycle.complete("answered");
  assert.equal(answered.task.state, "answered");
  assert.equal(answered.task.runtimeExited, true);

  const unverified = fixture();
  unverified.lifecycle.complete("unverified");
  assert.equal(unverified.task.state, "unknown");
  assert.equal(unverified.task.runtimeExited, true);
});

test("settleFailure records a confirmed ordinary failure", async () => {
  const f = fixture(50);
  const fake = fakeSession();
  f.lifecycle.begin(undefined, 2_000);
  f.lifecycle.attachSession(fake.session);
  f.lifecycle.settleStartup();

  assert.deepEqual(await f.lifecycle.settleFailure(50), {
    state: "failed",
    runtimeExited: true,
  });
  assert.equal(f.task.state, "failed");
  assert.equal(f.task.runtimeExited, true);
  assert.equal(f.lifecycle.failure, undefined);
  assert.deepEqual(fake.calls, { abort: 1, emit: 0, dispose: 1, flush: 1 });
  f.lifecycle.dispose();
});

test("settleFailure keeps an unconfirmed shutdown as shutdown failure evidence", async () => {
  const f = fixture(10);
  const fake = fakeSession({ abort: () => new Promise<void>(() => {}) });
  f.lifecycle.begin(undefined, 2_000);
  f.lifecycle.attachSession(fake.session);
  f.lifecycle.settleStartup();

  const settlement = await f.lifecycle.settleFailure(10);
  assert.deepEqual(settlement, {
    state: "unknown",
    runtimeExited: false,
    shutdownFailure: {
      stage: "agent.shutdown",
      code: "ERR_AGENT_STOP_UNCONFIRMED",
      reason: "Pi session shutdown exceeded 10 ms; startup, extension shutdown or local execution exit is unconfirmed",
    },
  });
  assert.deepEqual(f.lifecycle.failure, settlement.shutdownFailure);
  assert.equal(f.task.state, "unknown");
  assert.equal(f.task.runtimeExited, false);
  f.lifecycle.dispose();
});

test("an unconfirmed runtime exit is final even if the underlying shutdown later completes", async () => {
  const f = fixture(10);
  const abort = Promise.withResolvers<void>();
  const fake = fakeSession({ abort: () => abort.promise });
  f.lifecycle.begin(undefined, 2_000);
  f.lifecycle.attachSession(fake.session);
  f.lifecycle.settleStartup();

  const settlement = await f.lifecycle.settleRuntimeExit(10);
  assert.equal(settlement.state, "unknown");
  assert.equal(settlement.runtimeExited, false);
  assert.equal(f.task.state, "unknown");
  assert.equal(f.task.runtimeExited, false);

  abort.resolve();
  await sleep(0);
  assert.deepEqual(await f.lifecycle.settleFailure(10), settlement);
  assert.equal(f.task.state, "unknown");
  assert.equal(fake.calls.abort, 1);
  f.lifecycle.dispose();
});

test("an unconfirmed failure settlement is final even if shutdown later completes", async () => {
  const f = fixture(10);
  const abort = Promise.withResolvers<void>();
  const fake = fakeSession({ abort: () => abort.promise });
  f.lifecycle.begin(undefined, 2_000);
  f.lifecycle.attachSession(fake.session);
  f.lifecycle.settleStartup();

  const settlement = await f.lifecycle.settleFailure(10);
  assert.equal(settlement.state, "unknown");
  assert.equal(settlement.runtimeExited, false);

  abort.resolve();
  await sleep(0);
  assert.deepEqual(await f.lifecycle.settleRuntimeExit(10), settlement);
  assert.equal(f.task.state, "unknown");
  assert.equal(f.task.runtimeExited, false);
  f.lifecycle.dispose();
});

test("cancel after an unconfirmed settlement cannot promote a late shutdown to success", async () => {
  const f = fixture(10);
  const abort = Promise.withResolvers<void>();
  const fake = fakeSession({ abort: () => abort.promise });
  f.lifecycle.begin(undefined, 2_000);
  f.lifecycle.attachSession(fake.session);
  f.lifecycle.settleStartup();

  const settlement = await f.lifecycle.settleRuntimeExit(10);
  assert.equal(settlement.state, "unknown");

  abort.resolve();
  await sleep(0);
  assert.deepEqual(await f.lifecycle.cancel(), {
    state: "unknown",
    runtimeExited: false,
    confirmed: false,
  });
  assert.equal(f.task.state, "unknown");
  assert.equal(f.task.runtimeExited, false);
  assert.equal(fake.calls.abort, 1);
  f.lifecycle.dispose();
});

test("a concurrent cancel wins over settleFailure's confirmed failure transition", async () => {
  const f = fixture(100);
  const abort = Promise.withResolvers<void>();
  const fake = fakeSession({ abort: () => abort.promise });
  f.lifecycle.begin(undefined, 2_000);
  f.lifecycle.attachSession(fake.session);
  f.lifecycle.settleStartup();

  const failureSettlement = f.lifecycle.settleFailure(100);
  await sleep(0);
  const stop = f.lifecycle.cancel();
  abort.resolve();

  assert.deepEqual(await failureSettlement, {
    state: "cancelled",
    runtimeExited: true,
  });
  assert.deepEqual(await stop, {
    state: "cancelled",
    runtimeExited: true,
    confirmed: true,
  });
  assert.equal(f.task.state, "cancelled");
  assert.equal(f.task.runtimeExited, true);
  f.lifecycle.dispose();
});

test("the first failure cause survives a later deadline during shutdown", async () => {
  const f = fixture(50);
  const fake = fakeSession();
  f.lifecycle.begin(undefined, 5);
  f.lifecycle.attachSession(fake.session);
  f.lifecycle.settleStartup();

  f.lifecycle.requestFailure({
    stage: "agent.budget",
    code: "ERR_AGENT_STEP_BUDGET_EXCEEDED",
    reason: "Agent step budget exceeded",
  });
  await sleep(20);

  assert.deepEqual(f.lifecycle.failure, {
    stage: "agent.budget",
    code: "ERR_AGENT_STEP_BUDGET_EXCEEDED",
    reason: "Agent step budget exceeded",
  });
  assert.equal(f.task.error, "Agent step budget exceeded");
  f.lifecycle.dispose();
});

test("extension shutdown runs when extensions had started", async () => {
  const f = fixture(50);
  const fake = fakeSession();
  f.lifecycle.begin(undefined, 2_000);
  f.lifecycle.attachSession(fake.session);
  f.lifecycle.markExtensionsStarted();
  f.lifecycle.settleStartup();

  await f.lifecycle.cancel();
  assert.equal(fake.calls.emit, 1);
  f.lifecycle.dispose();
});

test("repeated cancel returns the same stop promise", () => {
  const f = fixture(50);
  f.lifecycle.begin(undefined, 2_000);
  const first = f.lifecycle.cancel();
  assert.equal(f.lifecycle.cancel(), first);
  f.lifecycle.dispose();
});

test("a started local shell must exit before cancellation is confirmed", async () => {
  const f = fixture(50);
  const fake = fakeSession();
  f.lifecycle.begin(undefined, 2_000);
  f.lifecycle.attachSession(fake.session);
  f.lifecycle.settleStartup();
  f.lifecycle.shellStarted("shell-1");

  const stop = f.lifecycle.cancel();
  await sleep(10);
  assert.equal(f.lifecycle.hasPendingShells, true);
  f.lifecycle.shellExited("shell-1");

  assert.deepEqual(await stop, { state: "cancelled", runtimeExited: true, confirmed: true });
  assert.equal(f.lifecycle.hasPendingShells, false);
  f.lifecycle.dispose();
});

test("an exiting local shell keeps its cleanup error as the stop cause", async () => {
  const f = fixture(10);
  const fake = fakeSession();
  f.lifecycle.begin(undefined, 2_000);
  f.lifecycle.attachSession(fake.session);
  f.lifecycle.settleStartup();
  f.lifecycle.shellStarted("shell-1");

  const stop = f.lifecycle.cancel();
  const error = Object.assign(new Error("shell exit secret"), { code: "ERR_SHELL_EXIT" });
  f.lifecycle.shellExited("shell-1", error);

  assert.deepEqual(await stop, { state: "unknown", runtimeExited: false, confirmed: false });
  assert.equal(f.task.error, "shell exit [redacted]");
  assert.deepEqual(f.lifecycle.failure, {
    stage: "agent.shutdown",
    code: "ERR_AGENT_STOP_UNCONFIRMED",
    reason: "shell exit [redacted]",
    cause: {
      stage: "shell.cleanup",
      code: "ERR_SHELL_EXIT",
      reason: "shell exit [redacted]",
    },
  });
  f.lifecycle.dispose();
});

test("extension session_shutdown errors keep the real reason", async () => {
  const f = fixture(50);
  const fake = fakeSession();
  f.lifecycle.begin(undefined, 2_000);
  f.lifecycle.attachSession(fake.session);
  f.lifecycle.markExtensionsStarted();
  f.lifecycle.settleStartup();
  f.lifecycle.noteShutdownFailure("Pi extension shutdown secret failed");

  const stop = await f.lifecycle.cancel();
  assert.deepEqual(stop, { state: "unknown", runtimeExited: false, confirmed: false });
  assert.match(f.task.error ?? "", /Pi extension shutdown secret failed/);
  assert.match(f.lifecycle.failure?.reason ?? "", /Pi extension shutdown \[redacted\] failed/);
  assert.equal(f.lifecycle.failure?.code, "ERR_AGENT_STOP_UNCONFIRMED");
  f.lifecycle.dispose();
});

test("settings flush and drain failures remain visible in the stop reason", async () => {
  const f = fixture(50);
  const fake = fakeSession({
    flush: async () => {
      throw new Error("settings disk full: secret");
    },
  });
  f.lifecycle.begin(undefined, 2_000);
  f.lifecycle.attachSession(fake.session);
  f.lifecycle.settleStartup();

  const stop = await f.lifecycle.cancel();
  assert.deepEqual(stop, { state: "unknown", runtimeExited: false, confirmed: false });
  assert.match(f.task.error ?? "", /settings disk full: secret/);
  assert.match(f.lifecycle.failure?.reason ?? "", /settings disk full: \[redacted\]/);
  assert.doesNotMatch(f.task.error ?? "", /timeout/i);
  f.lifecycle.dispose();
});

test("settings drain errors remain visible in the stop reason", async () => {
  const f = fixture(50);
  const fake = fakeSession({
    drainErrors: () => [{
      scope: "project",
      path: "/workspace/.pi/settings.json",
      error: new Error("invalid secret value"),
    }],
  });
  f.lifecycle.begin(undefined, 2_000);
  f.lifecycle.attachSession(fake.session);
  f.lifecycle.settleStartup();

  const stop = await f.lifecycle.cancel();
  assert.deepEqual(stop, { state: "unknown", runtimeExited: false, confirmed: false });
  assert.match(f.task.error ?? "", /project \/workspace\/\.pi\/settings\.json: invalid secret value/);
  assert.match(f.lifecycle.failure?.reason ?? "", /invalid \[redacted\] value/);
  f.lifecycle.dispose();
});

test("dispose clears the deadline and detachAbort removes the listener", async () => {
  const f = fixture(50);
  const controller = new AbortController();
  f.lifecycle.begin(controller.signal, 5);
  f.lifecycle.detachAbort(controller.signal);
  f.lifecycle.dispose();

  await sleep(30);
  controller.abort();
  assert.equal(f.task.state, "running");
  assert.equal(f.lifecycle.failure, undefined);
  assert.equal(f.cancelledInteractions, 0);
});

test("an actual deadline failure reports agent.deadline", async () => {
  const f = fixture(10);
  const fake = fakeSession();
  f.lifecycle.begin(undefined, 5);
  f.lifecycle.attachSession(fake.session);
  f.lifecycle.settleStartup();

  await sleep(50);
  assert.equal(f.lifecycle.failure?.stage, "agent.deadline");
  assert.equal(f.lifecycle.failure?.code, "ERR_AGENT_DEADLINE_EXCEEDED");
  assert.equal(f.task.error, "Task deadline exceeded");
  f.lifecycle.dispose();
});
