import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import type { UserActionRef } from "@lulu/contracts";
import { RobotFaceController } from "@lulu/runtime/face";
import { createBuiltinPluginDefinitions } from "../business/plugins/builtin/index.js";
import type { PluginController } from "../business/plugins/core/controller.js";
import type { ClientEvent } from "../shared/protocol/index.js";
import type {
  PluginContext,
  PluginDefinition,
  PluginManifest,
  PluginServiceId,
  PluginStageSlot,
} from "../business/plugins/core/contracts.js";
import { PluginHost } from "../business/plugins/core/host.js";
import type { PluginEvent } from "../shared/plugin-api/index.js";
import { createPluginGateway } from "../quickjs-host/controllers/plugins.js";
import { waitFor } from "./helpers/async.js";
import { manifestFactory } from "./helpers/factories.js";

const makeManifest = manifestFactory({ author: { name: "Lulu" }, activation: "startup" });

function userAction(): UserActionRef {
  return {
    event_id: "event-plugin-test",
    ui_session_id: "ui-plugin-test",
    kind: "tap",
    captured_at: "2026-11-30T12:00:00.000Z",
    expires_at: "2026-11-30T12:05:00.000Z",
  };
}

function adapterController(host: PluginHost): PluginController {
  return {
    snapshots: () => host.snapshots(),
    subscribe: (listener) => host.subscribe(listener),
    attachFaceController: () => undefined,
    startStartupPlugins: () => host.startStartupPlugins(),
    activeStagePresentation: () => host.stage.activePresentation(),
    resumableStage: () => host.resumableStage(),
    refresh: async (id: string) => {
      await host.get(id).auth?.refresh();
      return host.snapshots();
    },
    setEnabled: (id: string, enabled: boolean) => host.setEnabled(id, enabled),
    configure: (id: string, enabled: boolean, values: Record<string, string>) =>
      host.configure(id, enabled, values),
    sendCommand: (id: string, command: unknown) => host.sendCommand(id, command),
    beginLogin: async (id: string) => {
      const auth = host.get(id).auth;
      if (!auth) throw new Error(`Plugin has no login: ${id}`);
      return auth.begin();
    },
    cancelLogin: async (id: string, sessionId?: string) => {
      await host.get(id).auth?.cancel(sessionId);
    },
    logout: async (id: string) => {
      await host.get(id).auth?.logout();
    },
    resumeStage: (id?: string) => host.resumePluginStage(id),
    exitStage: (id: string) => host.stage.exitPluginStage(id),
    reportStageCrash: (id: string, slot: PluginStageSlot, failure: unknown) =>
      host.reportStageCrash(id, slot, failure),
  } satisfies Partial<PluginController> as unknown as PluginController;
}

const waitForPlugin = (predicate: () => boolean) =>
  waitFor(predicate, 2_000, { message: "Timed out waiting for plugin lifecycle state" });

describe("RN plugin lifecycle contract", () => {
  it("boots dependency DAGs, persists configuration offline, and unwinds consumers with their provider", async () => {
    const db = new DatabaseSync(":memory:");
    const events: string[] = [];
    const serviceId = "test.inventory" as PluginServiceId;

    const provider: PluginDefinition<Record<string, never>> = {
      manifest: makeManifest("test-provider", {
        provides: [{ id: serviceId, version: "1.0.0" }],
      }),
      initialState: () => ({}),
      create(ctx) {
        return {
          async start() {
            events.push("provider:start");
            ctx.services.provide(serviceId, { count: 42 }, ctx.scope);
            ctx.scope.onDispose(() => { events.push("provider:cleanup"); });
          },
          async stop(reason) {
            events.push(`provider:stop:${reason}`);
          },
        };
      },
    };

    const consumer: PluginDefinition<{ view: string }, string> = {
      manifest: makeManifest("test-consumer", {
        dependencies: [{ service: serviceId, versionRange: "^1.0.0" }],
      }),
      initialState: (storage) => ({ view: String(storage.get("tone") ?? "unset") }),
      create(ctx) {
        return {
          async start() {
            const service = ctx.services.get<{ count: number }>(serviceId);
            ctx.setState({ view: `${service.count}:${String(ctx.storage.get("tone") ?? "unset")}` });
            events.push("consumer:start");
            ctx.scope.onDispose(() => { events.push("consumer:cleanup"); });
          },
          async configure(values) {
            ctx.storage.set("tone", values.tone);
            ctx.setState({ view: `${ctx.services.get<{ count: number }>(serviceId).count}:${values.tone}` });
            events.push(`consumer:configure:${values.tone}`);
          },
          async handleCommand(command) {
            return `${command}:${ctx.getState().view}`;
          },
          async stop(reason) {
            events.push(`consumer:stop:${reason}`);
          },
        };
      },
    };

    const host = new PluginHost(db, [consumer, provider]);
    try {
      await host.startStartupPlugins();
      assert.deepEqual(events.slice(0, 2), ["provider:start", "consumer:start"]);
      assert.equal(host.snapshot("test-provider").lifecycle, "active");
      assert.equal(host.snapshot("test-consumer").lifecycle, "active");
      assert.equal(host.snapshot("test-consumer").dependencies[0]?.satisfied, true);

      const configured = await host.configure("test-consumer", true, { tone: "calm" });
      assert.equal(configured.configuration.tone, "calm");
      assert.deepEqual(configured.state, { view: "42:calm" });
      assert.equal(await host.sendCommand("test-consumer", "inspect"), "inspect:42:calm");

      await host.setEnabled("test-provider", false);
      assert.equal(host.snapshot("test-consumer").lifecycle, "waiting_dependency");
      assert.equal(host.snapshot("test-consumer").dependencies[0]?.satisfied, false);
      assert.ok(events.indexOf("consumer:stop:dependency_lost") > events.indexOf("provider:stop:disabled"));
      assert.ok(events.includes("consumer:cleanup"));

      const offline = await host.configure("test-consumer", false, { tone: "warm" });
      assert.equal(offline.enabled, false);
      assert.equal(offline.configuration.tone, "warm");

      await host.setEnabled("test-provider", true);
      const restored = await host.setEnabled("test-consumer", true);
      assert.equal(restored.lifecycle, "active");
      assert.deepEqual(restored.state, { view: "42:warm" });

    } finally {
      await host.close();
      db.close();
    }
  });

  it("keeps voice and task AI contributions active together and isolates permission failures", async () => {
    const db = new DatabaseSync(":memory:");
    const taskContext = {
      taskId: "task-test",
      workspaceRoot: "/tmp/workspace",
      approvalMode: "ask" as const,
      commandTimeoutMs: 5_000,
    };
    let failedCleanup = 0;

    const healthy: PluginDefinition<Record<string, never>> = {
      manifest: makeManifest("a-healthy-tools", { permissions: ["ai.tools"] }),
      initialState: () => ({}),
      create(ctx) {
        ctx.ai!.useContribution({
          voiceTools: [{
            name: "plugin_voice_probe",
            description: "voice channel probe",
            parametersJsonSchema: { type: "object", properties: {} },
            execute: async () => ({ channel: "voice" }),
          }],
          taskTools: () => [{
            name: "plugin_task_probe",
            description: "task channel probe",
            parametersJsonSchema: { type: "object", properties: {} },
            execute: async () => ({ channel: "task" }),
          } as never],
          skillPaths: ["/plugins/a-healthy-tools/SKILL.md"],
        });
        return { async start() {} };
      },
    };

    const denied: PluginDefinition<Record<string, never>> = {
      manifest: makeManifest("b-denied-tools", { permissions: ["ai.context"] }),
      initialState: () => ({}),
      create(ctx) {
        ctx.scope.onDispose(() => { failedCleanup += 1; });
        return {
          async start() {
            ctx.ai!.useContribution({ voiceTools: [] });
          },
        };
      },
    };

    const host = new PluginHost(db, [healthy, denied]);
    try {
      await host.startStartupPlugins();
      assert.equal(host.snapshot("a-healthy-tools").lifecycle, "active");
      assert.equal(host.snapshot("b-denied-tools").lifecycle, "failed");
      assert.deepEqual(
        { stage: host.snapshot("b-denied-tools").lastError?.stage, code: host.snapshot("b-denied-tools").lastError?.code },
        { stage: "plugin.ai.useContribution", code: "ERR_PLUGIN_PERMISSION_DENIED" },
      );
      assert.equal(failedCleanup, 1);
      assert.deepEqual(host.ai.voiceTools().map(tool => tool.name), ["plugin_voice_probe"]);
      assert.deepEqual(host.contribution(taskContext).tools.map(tool => tool.name), ["plugin_task_probe"]);
      assert.deepEqual(host.contribution(taskContext).skillPaths, ["/plugins/a-healthy-tools/SKILL.md"]);

      await host.setEnabled("a-healthy-tools", false);
      assert.deepEqual(host.ai.voiceTools(), []);
      assert.deepEqual(host.contribution(taskContext).tools, []);
      assert.deepEqual(host.contribution(taskContext).skillPaths, []);
    } finally {
      await host.close();
      db.close();
    }
  });

  it("passes RN adapter controls through the production PluginController UI action guard", async () => {
    const { PluginController } = await import("../business/plugins/core/controller.js");
    const db = new DatabaseSync(":memory:");
    const actions: UserActionRef[] = [];
    const controller = new PluginController(
      createBuiltinPluginDefinitions(),
      {
        database: db,
        runBackgroundTask: async () => assert.fail("Enabling a plugin must not start an Agent task"),
        assertUiAction: action => actions.push(action),
        isClosed: () => false,
      },
    );
    const adapter = createPluginGateway(controller, new RobotFaceController(), () => {}, () => {}, () => {});
    const action = userAction();
    try {
      await adapter.control({ id: "undercover", type: "enable", enabled: false }, action);
      assert.deepEqual(actions, [action]);
      assert.equal(adapter.snapshot().plugins.find(plugin => plugin.id === "undercover")?.enabled, false);
    } finally {
      adapter.close();
      await controller.close();
      db.close();
    }
  });

  it("reports a current stage-slot crash through the RN adapter and exits the live stage", async () => {
    const { PluginController } = await import("../business/plugins/core/controller.js");
    const db = new DatabaseSync(":memory:");
    const controller = new PluginController(
      createBuiltinPluginDefinitions(),
      {
        database: db,
        runBackgroundTask: async () => assert.fail("Opening the undercover lobby must not start an Agent task"),
        assertUiAction: () => undefined,
        isClosed: () => false,
      },
    );
    const adapter = createPluginGateway(controller, new RobotFaceController(), () => {}, () => {}, () => {});
    const events: PluginEvent[] = [];
    const unsubscribe = controller.subscribe(event => events.push(event));
    const action = userAction();
    try {
      adapter.start();
      await adapter.control({ id: "undercover", type: "enable", enabled: true }, action);
      await waitForPlugin(() => adapter.snapshot().plugins.find(plugin => plugin.id === "undercover")?.lifecycle === "active");
      await adapter.control({ id: "undercover", type: "command", command: { type: "open_lobby" } }, action);
      const stage = adapter.snapshot().stage;
      assert.ok(stage, "Opening the lobby must mount the undercover stage");
      const stageChanged = events.findLast((event): event is Extract<PluginEvent, { type: "stage_changed" }> =>
        event.type === "stage_changed" && event.pluginId === stage.pluginId);
      assert.ok(stageChanged?.snapshot, "A stage change must carry the owner snapshot from the same transition");
      assert.deepEqual(stageChanged.snapshot.stagePresentation, stage.presentation);
      assert.equal((stageChanged.snapshot.state as { phase?: string }).phase, "lobby");

      const failure = {
        stage: "plugin:undercover:ui.StageCanvas",
        code: "ERR_PLUGIN_STAGE_CRASH",
        reason: "synthetic component rejection for the error-isolation contract",
      };
      assert.equal(await adapter.control({
        id: "undercover", type: "stageCrash", revision: stage.revision + 1, slot: "StageCanvas", failure,
      }, action), null);
      assert.equal(adapter.snapshot().stage?.revision, stage.revision, "A stale slot report must not exit the current stage");

      assert.deepEqual(await adapter.control({
        id: "undercover", type: "stageCrash", revision: stage.revision, slot: "StageCanvas", failure,
      }, action), failure);
      assert.equal(adapter.snapshot().stage, null);
      const undercoverPlugin = adapter.snapshot().plugins.find(plugin => plugin.id === "undercover");
      assert.equal(undercoverPlugin?.lastError?.stage, failure.stage);
      assert.equal(undercoverPlugin?.lastError?.code, failure.code);
    } finally {
      unsubscribe();
      adapter.close();
      await controller.close();
      db.close();
    }
  });

  it("replaces subscribers without duplicate starts or side effects and closes idempotently", async () => {
    const db = new DatabaseSync(":memory:");
    let starts = 0;
    let stops = 0;
    const plugin: PluginDefinition<Record<string, never>> = {
      manifest: makeManifest("test-subscriber"),
      initialState: () => ({}),
      create: () => ({
        async start() { starts += 1; },
        async stop() { stops += 1; },
      }),
    };
    const host = new PluginHost(db, [plugin]);
    const firstFace = new RobotFaceController();
    const firstEvents: ClientEvent[] = [];
    const first = createPluginGateway(adapterController(host), firstFace, event => firstEvents.push(event), () => {}, () => {});
    first.start();
    await waitForPlugin(() => host.snapshot("test-subscriber").lifecycle === "active");
    const initial = host.snapshots();
    assert.equal(initial.length, 1);
    assert.equal(initial[0]?.enabled, true);
    assert.equal(initial[0]?.lifecycle, "active");
    assert.ok(firstEvents.some(event => event.type === "plugin.event" && event.event.type === "state_changed" &&
      event.event.pluginId === "test-subscriber" && event.event.snapshot.lifecycle === "active"),
    "the first subscriber must receive the active snapshot before replacement");
    first.close();
    firstFace.dispose();
    const firstEventCount = firstEvents.length;

    const secondFace = new RobotFaceController();
    const secondEvents: ClientEvent[] = [];
    const secondController = adapterController(host);
    const startStartupPlugins = secondController.startStartupPlugins;
    let startupCalls = 0;
    secondController.startStartupPlugins = () => {
      startupCalls += 1;
      return startStartupPlugins();
    };
    const second = createPluginGateway(secondController, secondFace, event => secondEvents.push(event), () => {}, () => {});
    try {
      second.start();
      second.start();
      assert.deepEqual(second.snapshot().plugins, initial);
      assert.equal(startupCalls, 1, "the RN adapter must guard repeated startup requests");
      assert.equal(starts, 1);

      await host.setEnabled("test-subscriber", true);
      assert.equal(starts, 1, "enabling an active plugin must not start it twice");
      await host.setEnabled("test-subscriber", false);
      await host.setEnabled("test-subscriber", false);
      assert.equal(stops, 1, "disabling a stopped plugin must not stop it twice");
      assert.equal(host.snapshot("test-subscriber").lifecycle, "stopped");
      assert.ok(secondEvents.some(event => {
        if (event.type !== "plugin.event" || event.event.type !== "state_changed") return false;
        return event.event.pluginId === "test-subscriber" &&
          event.event.snapshot.enabled === false &&
          event.event.snapshot.lifecycle === "stopped";
      }), "the replacement subscriber must receive the exact stopped snapshot");
      assert.equal(firstEvents.length, firstEventCount, "the replaced subscriber must not receive later events");
    } finally {
      const eventCount = secondEvents.length;
      second.close();
      second.close();
      assert.equal(secondEvents.length, eventCount, "closing the RN adapter must not emit events");
      await host.setEnabled("test-subscriber", true);
      await waitForPlugin(() => host.snapshot("test-subscriber").lifecycle === "active");
      assert.equal(secondEvents.length, eventCount, "closing the RN adapter must unsubscribe its listener");
      secondFace.dispose();
      await host.close();
      await host.close();
      db.close();
    }
  });

  it("mirrors login state through the RN adapter and detaches all subscriptions on close", async () => {
    const db = new DatabaseSync(":memory:");
    const authCalls: string[] = [];
    let authContext: PluginContext<Record<string, never>> | undefined;
    const authPlugin: PluginDefinition<Record<string, never>> = {
      manifest: makeManifest("test-auth"),
      initialState: () => ({}),
      create(ctx) {
        authContext = ctx;
        return {
          async start() {},
          auth: {
            async begin() {
              authCalls.push("begin");
              ctx.setAuth({ state: "authorizing", sessionId: "login-1", url: "https://example.com/login" });
              return { sessionId: "login-1" };
            },
            async cancel(sessionId) {
              authCalls.push(`cancel:${sessionId}`);
              ctx.setAuth({ state: "signed_out" });
            },
            async logout() {
              authCalls.push("logout");
              ctx.setAuth({ state: "signed_out" });
            },
            async refresh() {
              authCalls.push("refresh");
            },
          },
        };
      },
    };

    const host = new PluginHost(db, [authPlugin]);
    const face = new RobotFaceController();
    const published: unknown[] = [];
    const authStates: boolean[] = [];
    const errors: string[] = [];
    const adapter = createPluginGateway(
      adapterController(host),
      face,
      event => published.push(event),
      active => authStates.push(active),
      (stage, error) => errors.push(`${stage}:${String(error)}`),
    );
    try {
      await host.startStartupPlugins();
      assert.deepEqual(authStates, [false]);

      const login = await adapter.control({ id: "test-auth", type: "login" }, userAction());
      assert.deepEqual(login, { sessionId: "login-1" });
      assert.equal(adapter.snapshot().plugins[0]?.auth?.state, "authorizing");
      assert.deepEqual(authStates, [false, true]);

      await adapter.control({ id: "test-auth", type: "cancelLogin", sessionId: "login-1" }, userAction());
      assert.equal(adapter.snapshot().plugins[0]?.auth?.state, "signed_out");
      assert.deepEqual(authStates, [false, true, false]);

      const configured = await adapter.control({
        id: "test-auth",
        type: "configure",
        enabled: true,
        values: { locale: "zh-CN" },
      }, userAction()) as { configuration: Record<string, string> };
      assert.equal(configured.configuration.locale, "zh-CN");
      await adapter.control({ id: "test-auth", type: "logout" }, userAction());
      assert.deepEqual(authCalls, ["begin", "cancel:login-1", "logout"]);
      assert.equal(errors.length, 0);
      assert.ok(published.some(event =>
        (event as { type?: string; event?: { type?: string } }).type === "plugin.event" &&
        (event as { event?: { type?: string } }).event?.type === "state_changed",
      ));

      adapter.close();
      const publishedBeforeClose = published.length;
      authContext?.setAuth({ state: "signed_in", accountLabel: "late" });
      assert.equal(published.length, publishedBeforeClose);
    } finally {
      adapter.close();
      await host.close();
      face.dispose();
      db.close();
    }
  });
});
