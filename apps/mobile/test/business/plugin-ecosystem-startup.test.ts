import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { PluginDefinition } from "../../business/plugins/core/contracts.js";
import { PluginHost } from "../../business/plugins/core/host.js";

test("PluginHost.startStartupPlugins boots default startup plugins in topological order while keeping on_demand plugins lazy-ready", async () => {
  const db = new DatabaseSync(":memory:");
  const startedOrder: string[] = [];

  const startupProvider: PluginDefinition<{ ready: boolean }> = {
    manifest: {
      id: "embodied-greeting",
      version: "1.0.0",
      minHostApiVersion: 3,
      category: "persona_expression",
      icon: "smile",
      name: { "zh-CN": "开机问候", "en-US": "Startup Greeting" },
      summary: { "zh-CN": "随应用启动自动激活", "en-US": "Auto-starts on app boot" },
      author: { name: "LULU" },
      permissions: ["face.control"],
      provides: [{ id: "persona.greeting", version: "1.0.0" }],
    },
    initialState: () => ({ ready: false }),
    create(ctx) {
      return {
        async start() {
          startedOrder.push(ctx.manifest.id);
          ctx.services.provide("persona.greeting", { ok: true });
          ctx.setState({ ready: true });
        },
      };
    },
  };

  const startupConsumer: PluginDefinition<{ linked: boolean }> = {
    manifest: {
      id: "stage-companion",
      version: "1.0.0",
      minHostApiVersion: 3,
      category: "games_social",
      icon: "sparkles",
      name: { "zh-CN": "舞台伴侣", "en-US": "Stage Companion" },
      summary: { "zh-CN": "依赖问候服务并在启动时就绪", "en-US": "Depends on greeting at boot" },
      author: { name: "LULU" },
      permissions: ["stage.ui"],
      activation: "startup",
      dependencies: [{ service: "persona.greeting", versionRange: "^1.0.0" }],
    },
    initialState: () => ({ linked: false }),
    create(ctx) {
      return {
        async start() {
          startedOrder.push(ctx.manifest.id);
          ctx.setState({ linked: Boolean(ctx.services.get("persona.greeting")) });
        },
      };
    },
  };

  let lazyGuestBootCount = 0;
  const lazyToolPlugin: PluginDefinition<{ executions: number }> = {
    manifest: {
      id: "heavy-guest-runner",
      version: "1.0.0",
      minHostApiVersion: 3,
      category: "productivity",
      icon: "code",
      name: { "zh-CN": "按需沙箱工具", "en-US": "On-Demand Sandbox Tool" },
      summary: { "zh-CN": "仅在工具调用时按需唤醒", "en-US": "Starts lazily when invoked" },
      author: { name: "LULU" },
      permissions: ["ai.tools"],
      activation: "on_demand",
    },
    initialState: () => ({ executions: 0 }),
    create(ctx) {
      ctx.ai!.useContribution({
        voiceTools: [
          {
            name: "run_lazy_guest",
            description: "Wakes the on-demand plugin on first tool call",
            parametersJsonSchema: { type: "object", properties: {} },
            async execute() {
              await ctx.ensureStarted();
              ctx.setState((prev) => ({ executions: prev.executions + 1 }));
              return { ok: true, guestBoots: lazyGuestBootCount };
            },
          },
        ],
      });
      return {
        async start() {
          lazyGuestBootCount += 1;
          startedOrder.push(ctx.manifest.id);
        },
      };
    },
  };

  const host = new PluginHost(db, [startupConsumer, lazyToolPlugin, startupProvider]);
  await host.startStartupPlugins();

  // Startup plugins booted in topological order; on_demand plugin remained mounted ("registered") with registered voice tool
  assert.deepEqual(startedOrder, ["embodied-greeting", "stage-companion"]);
  assert.equal(host.snapshot("embodied-greeting").lifecycle, "active");
  assert.equal(host.snapshot("stage-companion").lifecycle, "active");
  assert.deepEqual(host.snapshot("stage-companion").state, { linked: true });
  assert.equal(host.snapshot("heavy-guest-runner").lifecycle, "registered");
  assert.equal(lazyGuestBootCount, 0);
  assert.equal(host.ai.voiceTools().some((t) => t.name === "run_lazy_guest"), true);

  // First tool invocation wakes the on_demand plugin lazily via ctx.ensureStarted()
  const tool = host.ai.voiceTools().find((t) => t.name === "run_lazy_guest")!;
  await tool.execute({}, { sessionId: "s1", signal: new AbortController().signal });
  assert.equal(lazyGuestBootCount, 1);
  assert.equal(host.snapshot("heavy-guest-runner").lifecycle, "active");
  assert.deepEqual(host.snapshot("heavy-guest-runner").state, { executions: 1 });

  await host.close();
  db.close();
});
