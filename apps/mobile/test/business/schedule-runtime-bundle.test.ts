import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createScheduleNativePort } from "../../business/schedule/native-adapter.js";
import { wait } from "../helpers/async.js";
import { createMemoryVault, makeUiAction } from "../helpers/factories.js";
import {
  buildOpenAiSseResponse,
  createFakeNativeScheduleHost,
  createNodeCompatHost,
  loadBundledOpenRuntime,
  waitForCondition,
} from "../helpers/schedule.js";

test("MobileRuntime bundle: GitHub PAT guards, adoptConversationSession persistence, ScheduleHost bridge, 3-lane concurrency, interaction isolation, and rebuild cancel+reconcile", async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lulu-sched-rt-"));
  t.after(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  const vault = createMemoryVault();
  const fakeNative = createFakeNativeScheduleHost();

  // Mock fetch for https://mock-llm.local/v1 and https://api.github.com
  const originalFetch = globalThis.fetch;
  let releaseScheduleToolGate: (() => void) | undefined;
  let scheduleToolStartedCount = 0;
  let lastFgToolNames: string[] = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;

    if (url === "https://api.github.com/rate_limit") {
      const auth = new Headers(init?.headers).get("Authorization");
      if (auth === "Bearer github_pat_MOBILE_RUNTIME_1234") {
        return new Response(JSON.stringify({ rate: { limit: 5000, remaining: 4999, reset: 1900000000 } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 });
    }

    if (url.startsWith("https://api.github.com/repos/")) {
      return new Response(JSON.stringify({
        number: 88,
        title: "PR 88",
        state: "open",
        draft: false,
        merged: false,
        head: { sha: "sha88", ref: "feat" },
        base: { ref: "main" },
      }), { status: 200 });
    }

    if (url.startsWith("https://mock-llm.local/v1/chat/completions")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        messages?: Array<{ role: string; content: unknown }>;
        tools?: unknown[];
      };
      const messages = body.messages ?? [];
      const systemContent =
        typeof messages[0]?.content === "string"
          ? messages[0].content
          : JSON.stringify(messages[0]?.content ?? "");
      const isObserver =
        (!Array.isArray(body.tools) || body.tools.length === 0) &&
        (systemContent.includes("shouldFollowUp") || JSON.stringify(messages).includes("shouldFollowUp"));
      const lastUserIdx = messages.map((m) => m.role).lastIndexOf("user");
      const currentUserText = lastUserIdx >= 0 ? JSON.stringify(messages[lastUserIdx]?.content ?? "") : "";
      const currentToolResults =
        lastUserIdx >= 0
          ? messages.slice(lastUserIdx + 1).filter((m) => m.role === "tool")
          : [];

      if (isObserver) {
        return buildOpenAiSseResponse({
          type: "text",
          text: JSON.stringify({
            shouldFollowUp: true,
            title: "Check PR acme/app#88 CI",
            delaySeconds: 180,
            target: {
              kind: "github_pr",
              owner: "acme",
              repo: "app",
              pullNumber: 88,
            },
          }),
        });
      }

      if (currentUserText.includes("CREATE_AND_CHECK_PR_88")) {
        if (currentToolResults.length === 0) {
          return buildOpenAiSseResponse({
            type: "tool_calls",
            calls: [
              {
                id: "call_bash_pr_88",
                name: "bash",
                arguments: JSON.stringify({ command: "gh pr create --title PR88" }),
              },
            ],
          });
        }
        return buildOpenAiSseResponse({
          type: "text",
          text: "Opened PR #88 on acme/app. Waiting for CI checks.",
        });
      }

      if (currentUserText.includes("SCHED_CONTROL_HOME")) {
        if (currentToolResults.length === 0) {
          return buildOpenAiSseResponse({
            type: "tool_calls",
            calls: [
              {
                id: "call_sched_list_home",
                name: "list_home_devices",
                arguments: JSON.stringify({}),
              },
            ],
          });
        }
        if (currentToolResults.length === 1) {
          const listContent =
            typeof currentToolResults[0]!.content === "string"
              ? currentToolResults[0]!.content
              : Array.isArray(currentToolResults[0]!.content)
                ? (currentToolResults[0]!.content as Array<{ text?: string }>)
                    .map((p) => p.text ?? "")
                    .join("")
                : "";
          const listJson = JSON.parse(listContent) as {
            connectionId?: string;
            devices?: Array<{
              applianceId?: string;
              controls?: Array<{ controlId?: string; kind?: string; value?: unknown }>;
            }>;
          };
          const connectionId = listJson.connectionId ?? "";
          const device = listJson.devices?.[0];
          if (!device?.applianceId) throw new Error("fixture home list returned no appliance");
          const control = device.controls?.find((item) => item.kind === "toggle")
            ?? device.controls?.find((item) => item.kind === "action")
            ?? device.controls?.[0];
          if (!control?.controlId) throw new Error("fixture home list returned no control");
          const value = control.kind === "toggle"
            ? control.value !== true
            : control.kind === "action"
              ? undefined
              : control.value;
          return buildOpenAiSseResponse({
            type: "tool_calls",
            calls: [
              {
                id: "call_sched_home_1",
                name: "control_home_device",
                arguments: JSON.stringify({
                  connectionId,
                  applianceId: device.applianceId,
                  controlId: control.controlId,
                  ...(value !== undefined ? { value } : {}),
                }),
              },
            ],
          });
        }
        if (currentToolResults.length === 2) {
          return buildOpenAiSseResponse({
            type: "tool_calls",
            calls: [
              {
                id: "call_sched_report_ok",
                name: "schedule_report",
                arguments: JSON.stringify({
                  outcome: "ok",
                  importance: "notify",
                  summary: "书房灯已打开",
                }),
              },
            ],
          });
        }
        return buildOpenAiSseResponse({ type: "text", text: "书房灯已打开" });
      }

      if (currentUserText.includes("SCHED_NOTIFY_ONLY")) {
        if (currentToolResults.length === 0) {
          return buildOpenAiSseResponse({
            type: "tool_calls",
            calls: [
              {
                id: "call_sched_notify_only",
                name: "schedule_report",
                arguments: JSON.stringify({
                  outcome: "ok",
                  importance: "notify",
                  summary: "Notify delivery test",
                }),
              },
            ],
          });
        }
        return buildOpenAiSseResponse({ type: "text", text: "Notify delivery checked" });
      }

      if (currentUserText.includes("HOLD_SCHED_RUN")) {
        scheduleToolStartedCount++;
        await new Promise<void>((resolve) => {
          releaseScheduleToolGate = resolve;
          init?.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        if (init?.signal?.aborted) {
          throw Object.assign(new Error("Request aborted"), { name: "AbortError" });
        }
        return buildOpenAiSseResponse({ type: "text", text: "held schedule done" });
      }

      if (currentUserText.includes("FG_FAST_QUESTION")) {
        lastFgToolNames = Array.isArray(body.tools)
          ? body.tools
              .map((tool: any) =>
                typeof tool?.function?.name === "string"
                  ? tool.function.name
                  : typeof tool?.name === "string"
                    ? tool.name
                    : "",
              )
              .filter(Boolean)
          : [];
        return buildOpenAiSseResponse({ type: "text", text: "Foreground answered concurrently" });
      }

      return buildOpenAiSseResponse({ type: "text", text: `Echo: ${currentUserText}` });
    }

    return originalFetch(input, init);
  }) as typeof fetch;

  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const openRuntime = await loadBundledOpenRuntime(tempRoot);

  // Boot the first MobileRuntime with the production compatibility bundling.
  let runtime1 = await openRuntime(createNodeCompatHost(tempRoot), vault);
  try {
    const tap = () => makeUiAction(runtime1.uiSessionId, "tap");

    // 1. GitHub token UI action guard + secret redaction + verify
    assert.throws(
      () => runtime1.github.save("github_pat_MOBILE_RUNTIME_1234", makeUiAction(runtime1.uiSessionId, "voice_command")),
      /fresh explicit UI action/i,
    );
    const ghSaved = runtime1.github.save("github_pat_MOBILE_RUNTIME_1234", tap());
    assert.equal(ghSaved.configured, true);
    assert.ok(!ghSaved.tokenHint?.includes("github_pat_MOBILE_RUNTIME_1234"));
    assert.equal(
      runtime1.redactSecrets("failed with github_pat_MOBILE_RUNTIME_1234!"),
      "failed with [redacted]!",
    );
    const ghVerify = await runtime1.github.verify(tap());
    assert.equal(ghVerify.valid, true);
    assert.equal(ghVerify.rateLimit?.limit, 5000);
    assert.equal(runtime1.github.clear(tap()).configured, false);

    // Configure model + simulated home
    await runtime1.agent.models.configureLegacy({
      baseUrl: "https://mock-llm.local/v1",
      model: "mock-gpt",
      apiKey: "sk-mock-llm-1234",
    });
    await runtime1.home.configure({ mode: "simulation" }, tap());

    // Attach ScheduleHost
    await runtime1.schedule.attachNative(fakeNative.host, { foregroundActive: true });
    assert.equal(runtime1.schedule.exactAlarmStatus()?.mode, "exact");

    // 2. adoptConversationSession persists across close/reopen & enforces guards
    assert.throws(
      () => runtime1.agent.adoptConversationSession("sess_bad/../x", tap()),
      /runtimeInvalidScheduleSession/,
    );
    assert.throws(
      () => runtime1.agent.adoptConversationSession("sess_adopted_1", makeUiAction(runtime1.uiSessionId, "voice_command")),
      /fresh explicit UI action/i,
    );
    const adopted = runtime1.agent.adoptConversationSession("sess_adopted_1", tap());
    assert.equal(adopted.conversationId, "sess_adopted_1");
    assert.equal(runtime1.agent.activeConversationId(), "sess_adopted_1");
  } finally {
    await runtime1.close();
  }

  // Reopen MobileRuntime against same tempRoot + vault -> verifies persisted conversationId
  const runtime2 = await openRuntime(createNodeCompatHost(tempRoot), vault);
  try {
    const tap = () => makeUiAction(runtime2.uiSessionId, "tap");
    assert.equal(runtime2.agent.activeConversationId(), "sess_adopted_1");

    await runtime2.schedule.attachNative(fakeNative.host, { foregroundActive: true });

    // Quiet hours mutation pushes syncQuietHours & updates isQuietHoursNow
    runtime2.schedule.addQuietHoursWindow(
      { id: "qh_all_day", startMinute: 0, endMinute: 23 * 60 + 59, enabled: true },
      tap(),
    );
    runtime2.schedule.setQuietHoursEnabled(false, tap());
    assert.equal(runtime2.schedule.isQuietHoursNow(), false);
    assert.ok(fakeNative.quietSnapshots.length >= 2);

    // Track activity & schedule interactions
    const activities: Array<{
      kind: string;
      ruleId?: string;
      notificationPosted?: boolean;
      notificationError?: { stage: string; code?: string | number; reason: string };
    }> = [];
    const interactions: Array<any> = [];
    runtime2.schedule.subscribeActivity((ev) => activities.push(ev));
    runtime2.schedule.subscribeInteractions((ev) => interactions.push(ev));

    // 3. Foreground turn calling bash -> PostTurnScheduleObserver seeds check_only rule automatically
    const fgRes = await runtime2.agent.run("CREATE_AND_CHECK_PR_88", tap(), (step) => {
      if (step.phase === "awaiting_approval" && step.interaction) {
        runtime2.agent.respond(step.taskId!, step.interaction.id, {
          outcome: "allowed-once",
          userAction: tap(),
        });
      }
    });
    assert.match(fgRes.answer, /PR #88/);
    await waitForCondition(() =>
      runtime2.schedule
        .listRules({ origin: "agent_inferred" })
        .some((r) => r.dedupeKey === "github_pr:acme/app#88" && r.executionPolicy === "check_only"),
    );

    // 4. Create an authorized_action schedule rule that triggers control_home_device (awaiting_approval)
    const { rule: authRule1 } = runtime2.schedule.createRule({
      title: "开客厅灯检查",
      prompt: "SCHED_CONTROL_HOME rule 1",
      origin: "user",
      executionPolicy: "authorized_action",
      trigger: { kind: "interval", everySeconds: 3600 },
    });
    await waitForCondition(() =>
      fakeNative.syncedAlarms.some((list) => list.some((a) => a.ruleId === authRule1.id)),
    );

    // Run rule 1 -> pauses at awaiting_approval -> emits subscribeInteractions
    await runtime2.schedule.setForegroundActive(false);
    const run1Promise = runtime2.schedule.runRuleNow(authRule1.id);
    await waitForCondition(
      () =>
        interactions.some((ev) => ev.type === "requested" && ev.ruleId === authRule1.id) ||
        runtime2.schedule.listRuns(authRule1.id).some((r) => r.status !== "running"),
    );

    const req1 = runtime2.schedule.pendingInteractions().find((ev) => ev.ruleId === authRule1.id);
    assert.ok(
      req1,
      `Expected pending schedule interaction, runs=${JSON.stringify(runtime2.schedule.listRuns(authRule1.id))}, interactions=${JSON.stringify(interactions)}`,
    );
    assert.equal(req1.interaction.kind, "approval");

    // WHILE schedule run is paused on schedule lane:
    // (a) Second rule on schedule lane cannot double-enter schedule lane
    const { rule: authRule2 } = runtime2.schedule.createRule({
      title: "第二个调度规则",
      prompt: "FG_FAST_QUESTION",
      origin: "user",
      executionPolicy: "check_only",
      trigger: { kind: "interval", everySeconds: 3600 },
    });
    await assert.rejects(
      () => runtime2.schedule.runRuleNow(authRule2.id),
      (error: any) => error?.code === "ERR_AGENT_LANE_BUSY",
    );

    // (b) Foreground turn STILL succeeds concurrently without hitting busy lock!
    const concurrentFg = await runtime2.agent.run("FG_FAST_QUESTION", tap(), () => {});
    assert.equal(concurrentFg.answer, "Foreground answered concurrently");

    // Resolve first scheduled interaction via respond -> settles & clears ONLY task 1, posts notification (background!)
    runtime2.agent.respond(req1.taskId, req1.interaction.id, {
      outcome: "allowed-once",
      userAction: tap(),
    });
    const run1Result = await run1Promise;
    assert.equal(run1Result.status, "succeeded", JSON.stringify(run1Result));
    assert.equal(run1Result.importance, "notify");
    await waitForCondition(() =>
      interactions.some((ev) => ev.type === "cleared" && ev.taskId === req1.taskId),
    );
    assert.equal(runtime2.schedule.pendingInteractions().length, 0);
    assert.ok(
      fakeNative.postedNotifications.some((n) => n.ruleId === authRule1.id && n.silent === false),
      "Settled background notify run should post native OS notification once",
    );
    assert.ok(
      activities.some((a) => a.kind === "run_settled" && a.ruleId === authRule1.id && a.notificationPosted === true),
    );

    // Tap notification event -> handleNativeEvents returns tappedRule & tappedRun
    fakeNative.pushEvent({
      kind: "notification_tapped",
      ruleId: authRule1.id,
      notificationId: run1Result.id,
      handle: run1Result.id,
      payloadJson: JSON.stringify({
        source: "notification",
        sessionId: run1Result.sessionId,
      }),
      occurredAtMs: Date.now(),
    });
    const tapped = await runtime2.schedule.handleNativeEvents();
    assert.equal(tapped.tappedRule?.id, authRule1.id);
    assert.equal(tapped.tappedRun?.id, run1Result.id);

    // 5. Multi-task interaction isolation: concurrent foreground + scheduled approval without cross-clearing
    let fgPaused: { taskId: string; interactionId: string } | undefined;
    let fgDone = false;
    const fgPausedPromise = runtime2.agent
      .run("CREATE_AND_CHECK_PR_88", tap(), (step) => {
        if (step.phase === "awaiting_approval" && step.interaction && step.taskId) {
          fgPaused = { taskId: step.taskId, interactionId: step.interaction.id };
        }
      })
      .then((res) => {
        fgDone = true;
        return res;
      });
    await waitForCondition(() => Boolean(fgPaused));

    const run1AgainPromise = runtime2.schedule.runRuleNow(authRule1.id);
    await waitForCondition(() => interactions.some((ev) => ev.type === "requested" && ev.taskId !== req1.taskId));
    const req2 = runtime2.schedule.pendingInteractions()[0]!;
    assert.notEqual(req2.taskId, fgPaused!.taskId);

    // Cancelling ONLY the scheduled interaction leaves foreground interaction untouched
    await runtime2.agent.cancelTask(req2.taskId);
    const run1Again = await run1AgainPromise;
    assert.notEqual(run1Again.status, "running");
    await waitForCondition(() =>
      interactions.some((ev) => ev.type === "cleared" && ev.taskId === req2.taskId),
    );
    assert.equal(fgDone, false, "Cancelling schedule task must not clear or settle foreground task");

    // Now respond to the foreground interaction and verify it completes cleanly
    runtime2.agent.respond(fgPaused!.taskId, fgPaused!.interactionId, {
      outcome: "allowed-once",
      userAction: tap(),
    });
    const fgResumedResult = await fgPausedPromise;
    assert.match(fgResumedResult.answer, /PR #88/);

    // 6. Home configuration updates taskTools dynamically without killing active schedule runs;
    // real model rebuild cancels active schedule run cleanly and restores healthy execution + reconcile
    const { rule: heldRule } = runtime2.schedule.createRule({
      title: "长耗时复查",
      prompt: "HOLD_SCHED_RUN",
      origin: "user",
      executionPolicy: "check_only",
      trigger: { kind: "interval", everySeconds: 3600 },
    });
    let heldSettledFlag = false;
    const heldPromise = runtime2.schedule.runRuleNow(heldRule.id).then((run) => {
      heldSettledFlag = true;
      return run;
    });
    await waitForCondition(() => scheduleToolStartedCount === 1);
    await runtime2.home.configure({ mode: "disabled" }, tap());
    await wait(30);
    assert.equal(heldSettledFlag, false, "Home configuration must not cancel an active schedule run");
    const dynamicToolsFg = await runtime2.agent.run("FG_FAST_QUESTION", tap(), () => {});
    assert.equal(dynamicToolsFg.answer, "Foreground answered concurrently");
    assert.equal(
      lastFgToolNames.includes("list_home_devices") || lastFgToolNames.includes("control_home_device"),
      false,
      `Expected home tools to unmount dynamically without executor rebuild, got: ${JSON.stringify(lastFgToolNames)}`,
    );

    await runtime2.agent.models.configureLegacy({
      baseUrl: "https://mock-llm.local/v1",
      model: "mock-gpt-v2",
      apiKey: "sk-mock-llm-1234",
    });
    const heldSettled = await heldPromise;
    assert.notEqual(heldSettled.status, "running");
    const postRebuildFg = await runtime2.agent.run("FG_FAST_QUESTION", tap(), () => {});
    assert.equal(postRebuildFg.answer, "Foreground answered concurrently");

    // Direct schedule-native-adapter unit assertion on drainEvents & permission normalization
    fakeNative.pushEvent({
      kind: "notification_tapped",
      ruleId: authRule1.id,
      notificationId: "lulu.sched.post.1",
      handle: run1Result.id,
      payloadJson: JSON.stringify({ source: "notification", sessionId: "sess_from_native" }),
      occurredAtMs: 1700000000000,
    });
    const directPort = createScheduleNativePort(fakeNative.host);
    const drained = directPort.drainEvents() as Array<{ kind: string; ruleId?: string; runId?: string; sessionId?: string }>;
    assert.equal(drained.length, 1);
    assert.equal(drained[0]?.kind, "notification_tapped");
    assert.equal(drained[0]?.runId, run1Result.id);
    assert.equal(drained[0]?.sessionId, "sess_from_native");
    assert.deepEqual(directPort.permissionStatus(), {
      notification: "granted",
      exactAlarmAllowed: true,
      exactAlarmDegraded: false,
    });

    // Verify notification delivery failures preserve stage, code, and redacted reason (Fix #2)
    runtime2.github.save("github_pat_MOBILE_NOTIFY_SECRET_99", tap());
    const origPostNotification = fakeNative.host.postNotification;
    fakeNative.host.postNotification = () => {
      throw Object.assign(
        new Error("OS permission denied for token github_pat_MOBILE_NOTIFY_SECRET_99"),
        { code: "ERR_OS_NOTIFY_DENIED" },
      );
    };
    const { rule: failingNotifyRule } = runtime2.schedule.createRule({
      title: "通知失败留痕检查",
      prompt: "SCHED_NOTIFY_ONLY",
      origin: "user",
      executionPolicy: "check_only",
      trigger: { kind: "interval", everySeconds: 3600 },
    });
    await runtime2.schedule.setForegroundActive(false);
    await runtime2.schedule.runRuleNow(failingNotifyRule.id);
    fakeNative.host.postNotification = origPostNotification;
    const notifyFailEv = activities.find(
      (ev) => ev.kind === "run_settled" && ev.ruleId === failingNotifyRule.id,
    );
    assert.ok(notifyFailEv, "Expected run_settled activity event for notification failure");
    assert.equal(notifyFailEv.notificationPosted, false);
    assert.equal(notifyFailEv.notificationError?.stage, "schedule.notification");
    assert.equal(notifyFailEv.notificationError?.code, "ERR_OS_NOTIFY_DENIED");
    assert.match(notifyFailEv.notificationError?.reason ?? "", /OS permission denied/);
    assert.ok(!notifyFailEv.notificationError?.reason.includes("github_pat_MOBILE_NOTIFY_SECRET_99"));
    void releaseScheduleToolGate;
  } finally {
    await runtime2.close();
  }
});
