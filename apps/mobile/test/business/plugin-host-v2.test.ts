import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { DualLoopAiBus } from "../../business/plugins/core/ai-bus.js";
import type { PluginDefinition } from "../../business/plugins/core/contracts.js";
import { createEffectScope } from "../../business/plugins/core/effect-scope.js";
import { PluginKernelError } from "../../shared/plugin-failure.js";
import { PluginHost } from "../../business/plugins/core/host.js";
import { compareSemVer, parseSemVer, satisfiesSemVerRange } from "../../business/plugins/core/semver.js";
import { makePluginManifest } from "../helpers/factories.js";

const makeManifest = makePluginManifest;

test("SemVer partial wildcards follow npm semantics for major-only, minor, and patch forms", () => {
  // `1` / `1.x` / `1.*` 表示整个主版本；`1.2` / `1.2.x` 收紧到同 minor；`1.2.3` 退化为精确匹配。
  for (const range of ["1", "1.x", "1.*", "1.X"]) {
    assert.equal(satisfiesSemVerRange("1.0.0", range), true, range);
    assert.equal(satisfiesSemVerRange("1.99.99", range), true, range);
    assert.equal(satisfiesSemVerRange("2.0.0", range), false, range);
  }
  for (const range of ["1.2", "1.2.x", "1.2.*"]) {
    assert.equal(satisfiesSemVerRange("1.2.0", range), true, range);
    assert.equal(satisfiesSemVerRange("1.2.99", range), true, range);
    assert.equal(satisfiesSemVerRange("1.3.0", range), false, range);
  }
  assert.equal(satisfiesSemVerRange("1.2.3", "1.2.3"), true);
  assert.equal(satisfiesSemVerRange("1.2.4", "1.2.3"), false);
  assert.equal(satisfiesSemVerRange("2.1.0", "^1.0.0 || 2.x"), true);
  // 通配不匹配 prerelease，与 `*` 的既有规则一致。
  assert.equal(satisfiesSemVerRange("1.2.3-beta", "1.x"), false);
  // 带 `^` / `~` 前缀的通配与 npm 一致：`^1.x` 等同 `^1`，不再当作语法错误。
  assert.equal(satisfiesSemVerRange("1.2.3", "^1.x"), true);
  assert.equal(satisfiesSemVerRange("2.0.0", "^1.x"), false);
  // 前导零与完整版本规则一致，不接受。
  assert.throws(
    () => satisfiesSemVerRange("1.2.3", "01.x"),
    (err: unknown) => err instanceof PluginKernelError && err.code === "ERR_PLUGIN_INVALID_SEMVER",
  );
  // npm 只允许通配出现在尾部，`1.x.2` / `x.1` 是非法区间，必须报错而不是降级成 `1.x` / `*`。
  for (const bad of ["1.x.2", "1.*.2", "x.1", "*.1.2", "x.x.2", "0.x.2"]) {
    assert.throws(
      () => satisfiesSemVerRange("1.5.0", bad),
      (err: unknown) => err instanceof PluginKernelError && err.code === "ERR_PLUGIN_INVALID_SEMVER",
      `${bad} should be rejected`,
    );
  }
  // 带前缀的错位通配同样 fail-closed；npm 会接受 `^1.x.2`，这里选择报错而不是放宽，
  // 仓库内没有这种写法，静默接受只会掩盖笔误。
  for (const bad of ["^1.x.2", "~1.x.2"]) {
    assert.throws(
      () => satisfiesSemVerRange("1.5.0", bad),
      (err: unknown) => err instanceof PluginKernelError && err.code === "ERR_PLUGIN_INVALID_SEMVER",
      `${bad} should be rejected`,
    );
  }
  // 通配重复出现在尾部（`1.x.x`）是合法写法。
  assert.equal(satisfiesSemVerRange("1.5.0", "1.x.x"), true);
  assert.equal(satisfiesSemVerRange("2.0.0", "1.x.x"), false);
});

test("SemVer caret/tilde ranges accept omitted components like npm", () => {
  // npm 把 `^1` 等同 `1.x`，`^0.0` 等同 `0.0.x`，`~1` 等同 `1.x`，`~1.2` 等同 `1.2.x`。
  assert.equal(satisfiesSemVerRange("1.2.3", "^1"), true);
  assert.equal(satisfiesSemVerRange("2.0.0", "^1"), false);
  assert.equal(satisfiesSemVerRange("1.2.3", "^1.x"), true);
  assert.equal(satisfiesSemVerRange("0.5.0", "^0"), true);
  assert.equal(satisfiesSemVerRange("1.0.0", "^0"), false);
  assert.equal(satisfiesSemVerRange("0.0.5", "^0.0"), true);
  assert.equal(satisfiesSemVerRange("0.1.0", "^0.0"), false);
  assert.equal(satisfiesSemVerRange("0.0.3", "^0.0.3"), true);
  assert.equal(satisfiesSemVerRange("0.0.4", "^0.0.3"), false);
  assert.equal(satisfiesSemVerRange("1.5.0", "~1"), true);
  assert.equal(satisfiesSemVerRange("2.0.0", "~1"), false);
  assert.equal(satisfiesSemVerRange("1.2.9", "~1.2"), true);
  assert.equal(satisfiesSemVerRange("1.3.0", "~1.2"), false);
  // 三位齐全时下界就是该版本，不能被当成缺位补成 1.2.0。
  assert.equal(satisfiesSemVerRange("1.2.0", "~1.2.3"), false);
  assert.equal(satisfiesSemVerRange("1.2.3", "~1.2.3"), true);
  assert.equal(satisfiesSemVerRange("1.0.0", "~0.0.3"), false);
  // 缺位写法同样不匹配 prerelease。
  assert.equal(satisfiesSemVerRange("1.0.0-rc.1", "^1"), false);
});

test("SemVer prerelease versions only satisfy ranges with a matching prerelease comparator", () => {
  // npm 规则：带 prerelease 的版本只在分支里存在同 [major,minor,patch] 的预发布比较器时才满足。
  assert.equal(satisfiesSemVerRange("2.0.0-alpha", ">=1.0.0"), false);
  assert.equal(satisfiesSemVerRange("1.2.3-beta", ">=1.0.0 <2.0.0"), false);
  assert.equal(satisfiesSemVerRange("1.2.3-beta", ">1.2.0"), false);
  assert.equal(satisfiesSemVerRange("1.0.0-rc.1", "<2.0.0"), false);
  assert.equal(satisfiesSemVerRange("1.2.3-beta.1", "~1.2.3-beta.1"), true);
  assert.equal(satisfiesSemVerRange("1.2.3-beta.2", "^1.2.3-beta.1"), true);
  // 下界本身的比较仍然生效：`1.2.3-beta` 小于 `1.2.3-beta.1`。
  assert.equal(satisfiesSemVerRange("1.2.3-beta", "~1.2.3-beta.1"), false);
  // 正式版本不受这条闸门影响。
  assert.equal(satisfiesSemVerRange("2.1.0", ">=1.0.0 <3.0.0"), true);
});

test("SemVer parser and range matcher validate caret, tilde, compound, and prerelease rules", () => {
  assert.deepEqual(parseSemVer("1.2.3"), { major: 1, minor: 2, patch: 3, prerelease: [], raw: "1.2.3" });
  assert.ok(compareSemVer("1.2.0", "1.2.0-alpha.1") > 0);
  assert.equal(satisfiesSemVerRange("1.4.2", "^1.2.0"), true);
  assert.equal(satisfiesSemVerRange("2.0.0", "^1.2.0"), false);
  assert.equal(satisfiesSemVerRange("0.2.5", "^0.2.1"), true);
  assert.equal(satisfiesSemVerRange("0.3.0", "^0.2.1"), false);
  assert.equal(satisfiesSemVerRange("1.2.9", "~1.2.3"), true);
  assert.equal(satisfiesSemVerRange("1.3.0", "~1.2.3"), false);
  assert.equal(satisfiesSemVerRange("2.1.0", "^1.0.0 || >=2.0.0 <3.0.0"), true);

  assert.throws(
    () => parseSemVer("not-a-semver", "bad-plugin"),
    (err: unknown) => err instanceof PluginKernelError && err.code === "ERR_PLUGIN_INVALID_SEMVER",
  );
});

test("EffectScope unwinds child forked scopes and cleanups in strict LIFO order", async () => {
  const order: string[] = [];
  const root = createEffectScope("plugin:tabletop", "tabletop");
  root.onDispose(() => {
    order.push("root-1");
  });
  root.onDispose(() => {
    order.push("root-2");
  });

  const nightScope = root.fork("night-1");
  nightScope.onDispose(() => {
    order.push("night-1-a");
  });
  nightScope.onDispose(() => {
    order.push("night-1-b");
  });

  const witchScope = nightScope.fork("witch");
  witchScope.onDispose(() => {
    order.push("witch-only");
  });

  await witchScope.dispose();
  assert.deepEqual(order, ["witch-only"]);
  assert.equal(witchScope.active, false);
  assert.equal(nightScope.active, true);

  await root.dispose();
  assert.deepEqual(order, ["witch-only", "night-1-b", "night-1-a", "root-2", "root-1"]);
  // Idempotent second dispose
  await root.dispose();
  assert.equal(order.length, 5);
});

test("PluginHost migrates legacy plugin_settings table and invokes version migrate() hook", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE plugin_settings (
      id TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL,
      configuration TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  db.prepare(
    "INSERT INTO plugin_settings (id, enabled, configuration, updated_at) VALUES (?, ?, ?, ?)",
  ).run("companion-cat", 1, JSON.stringify({ legacySpeed: "fast", followDistanceCm: 45 }), "2026-01-01T00:00:00Z");

  // First boot at v1.0.0 imports legacy settings
  const defV1: PluginDefinition<{ speedMode: string }, never> = {
    manifest: makeManifest("companion-cat", { version: "1.0.0", category: "vision_motion" }),
    initialState: (storage) => ({
      speedMode: storage.get<string>("legacySpeed") ?? "normal",
    }),
    create: () => ({ async start() {} }),
  };

  const hostV1 = new PluginHost(db, [defV1]);
  assert.equal(hostV1.snapshot("companion-cat").state.speedMode, "fast");
  await hostV1.close();

  // Second boot upgrades to v2.0.0 and runs migrate(fromVersion, toVersion, storage)
  let migratedPair: [string, string] | undefined;
  const lifecycle: string[] = [];
  const defV2: PluginDefinition<{ speedMode: string }, never> = {
    manifest: makeManifest("companion-cat", { version: "2.0.0", category: "vision_motion" }),
    migrate: (fromVer, toVer, storage) => {
      lifecycle.push("migrate");
      migratedPair = [fromVer, toVer];
      const legacy = storage.get<string>("legacySpeed");
      if (legacy) {
        storage.set("speedMode", legacy === "fast" ? "agile_v2" : "calm_v2");
        storage.delete("legacySpeed");
      }
    },
    initialState: (storage) => ({
      speedMode: storage.get<string>("speedMode") ?? "calm_v2",
    }),
    create: () => ({ async start() { lifecycle.push("start"); } }),
  };

  const hostV2 = new PluginHost(db, [defV2]);
  await hostV2.startAll();
  assert.deepEqual(migratedPair, ["1.0.0", "2.0.0"]);
  assert.deepEqual(lifecycle, ["migrate", "start"]);
  assert.equal(hostV2.snapshot("companion-cat").state.speedMode, "agile_v2");
  assert.equal(hostV2.snapshot("companion-cat").version, "2.0.0");

  await hostV2.close();
  db.close();
});

test("DAG topology rejects cycles and incompatible hard SemVer ranges with structured error codes", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const cycleA: PluginDefinition = {
      manifest: makeManifest("alpha-node", {
        provides: [{ id: "alpha.svc", version: "1.0.0" }],
        dependencies: [{ service: "beta.svc", versionRange: "^1.0.0" }],
      }),
      initialState: () => ({}),
      create: () => ({ async start() {} }),
    };
    const cycleB: PluginDefinition = {
      manifest: makeManifest("beta-node", {
        provides: [{ id: "beta.svc", version: "1.0.0" }],
        dependencies: [{ service: "alpha.svc", versionRange: "^1.0.0" }],
      }),
      initialState: () => ({}),
      create: () => ({ async start() {} }),
    };

    assert.throws(
      () => new PluginHost(db, [cycleA, cycleB]),
      (err: unknown) =>
        err instanceof PluginKernelError &&
        err.code === "ERR_PLUGIN_DEPENDENCY_CYCLE" &&
        err.message.includes("->"),
    );

    const providerV1: PluginDefinition = {
      manifest: makeManifest("vision-base", {
        provides: [{ id: "vision.tracker", version: "1.2.0" }],
      }),
      initialState: () => ({}),
      create: () => ({ async start() {} }),
    };
    const consumerNeedsV2: PluginDefinition = {
      manifest: makeManifest("tabletop-judge", {
        dependencies: [{ service: "vision.tracker", versionRange: "^2.0.0", optional: false }],
      }),
      initialState: () => ({}),
      create: () => ({ async start() {} }),
    };

    assert.throws(
      () => new PluginHost(db, [providerV1, consumerNeedsV2]),
      (err: unknown) =>
        err instanceof PluginKernelError && err.code === "ERR_PLUGIN_SERVICE_VERSION_MISMATCH",
    );
  } finally {
    db.close();
  }
});

test("DAG boots providers before consumers, cascades waiting_dependency on disable, and hot-swaps optional watchers", async () => {
  const db = new DatabaseSync(":memory:");
  const events: string[] = [];
  let staleTrackerRef: { identify: () => string } | undefined;

  // Register upper plugins BEFORE foundational provider to prove topological sorting
  const tabletopDef: PluginDefinition<{ trackedUser: string }, never> = {
    manifest: makeManifest("tabletop-judge", {
      category: "games_social",
      permissions: ["stage.ui"],
      dependencies: [{ service: "vision.tracker", versionRange: "^1.1.0", optional: false }],
    }),
    initialState: () => ({ trackedUser: "none" }),
    create: (ctx) => ({
      async start() {
        events.push("start:tabletop");
        const tracker = ctx.services.get<{ identify: () => string }>("vision.tracker");
        staleTrackerRef = tracker;
        ctx.setState({ trackedUser: tracker.identify() });
        ctx.stage?.usePresentation({
          active: true,
          facePosture: { kind: "floating_top", scale: 0.34, chrome: "pill" },
          surfaces: {
            canvas: true,
            capsule: null,
            drawer: { initialDetent: "large", allowUserSwipeCollapse: false },
            companion: false,
          },
          hostChrome: { hideDefaultDock: true, confirmSystemBackExit: false },
        });
        ctx.scope.onDispose(() => {
          events.push("dispose:tabletop-scope");
        });
      },
    }),
  };

  const softCompanionDef: PluginDefinition<{ enhanced: boolean }, never> = {
    manifest: makeManifest("ambient-greeter", {
      category: "persona_expression",
      dependencies: [{ service: "vision.tracker", versionRange: "^1.0.0", optional: true }],
    }),
    initialState: () => ({ enhanced: false }),
    create: (ctx) => ({
      async start() {
        events.push("start:greeter");
        ctx.services.whenAvailable<{ identify: () => string }>("vision.tracker", (svc, depScope) => {
          events.push(`greeter:bound:${svc.identify()}`);
          ctx.setState({ enhanced: true });
          depScope.onDispose(() => {
            events.push("greeter:unbound");
            ctx.setState({ enhanced: false });
          });
        });
      },
    }),
  };

  const visionProviderDef: PluginDefinition = {
    manifest: makeManifest("vision-identity", {
      category: "vision_motion",
      provides: [{ id: "vision.tracker", version: "1.3.0" }],
    }),
    initialState: () => ({}),
    create: (ctx) => ({
      async start() {
        events.push("start:vision");
        ctx.services.provide("vision.tracker", {
          identify: () => "player-seat-3",
        });
      },
    }),
  };

  const host = new PluginHost(db, [tabletopDef, softCompanionDef, visionProviderDef]);
  try {
    // Before startAll, tabletop has an unsatisfied hard dependency
    assert.equal(host.snapshot("tabletop-judge").lifecycle, "waiting_dependency");

    await host.startAll();
    // Vision must start before tabletop, and tabletop must now be active with stage presentation
    assert.equal(events.indexOf("start:vision") < events.indexOf("start:tabletop"), true);
    assert.equal(host.snapshot("tabletop-judge").lifecycle, "active");
    assert.equal(host.snapshot("tabletop-judge").state.trackedUser, "player-seat-3");
    assert.equal(host.stage.activePluginId(), "tabletop-judge");

    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(host.snapshot("ambient-greeter").state.enhanced, true);

    // Disabling foundational vision-identity suspends tabletop-judge into waiting_dependency
    // and unwinds tabletop stage presentation + soft watcher's depScope!
    await host.setEnabled("vision-identity", false);
    assert.equal(host.snapshot("vision-identity").lifecycle, "stopped");
    assert.equal(host.snapshot("tabletop-judge").lifecycle, "waiting_dependency");
    assert.equal(host.snapshot("tabletop-judge").enabled, true);
    assert.equal(host.stage.activePluginId(), null);
    assert.equal(host.snapshot("ambient-greeter").lifecycle, "active");
    assert.equal(host.snapshot("ambient-greeter").state.enhanced, false);
    assert.ok(events.includes("dispose:tabletop-scope"));
    assert.ok(events.includes("greeter:unbound"));

    // Calling a retained service reference after provider stopped must throw ERR_PLUGIN_SERVICE_UNAVAILABLE
    assert.throws(
      () => staleTrackerRef!.identify(),
      (err: unknown) =>
        err instanceof PluginKernelError && err.code === "ERR_PLUGIN_SERVICE_UNAVAILABLE",
    );

    // Re-enabling vision-identity automatically wakes tabletop-judge and re-binds soft watcher
    await host.setEnabled("vision-identity", true);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(host.snapshot("vision-identity").lifecycle, "active");
    assert.equal(host.snapshot("tabletop-judge").lifecycle, "active");
    assert.equal(host.stage.activePluginId(), "tabletop-judge");
    assert.equal(host.snapshot("ambient-greeter").state.enhanced, true);
  } finally {
    await host.close();
    db.close();
  }
});

test("DualLoopAiBus enforces permissions, Fail-Closed bail guards, and isolated 80ms voice waterfall budget", async () => {
  const scope = createEffectScope("plugin:test", "test-plugin");
  const bus = new DualLoopAiBus(() => "test-plugin");

  const unprivileged = bus.createScopedCapability(
    makeManifest("no-intercept", { permissions: ["ai.context"] }),
    scope,
  )!;
  assert.throws(
    () => unprivileged.interceptToolCall(() => undefined),
    (err: unknown) =>
      err instanceof PluginKernelError && err.code === "ERR_PLUGIN_PERMISSION_DENIED",
  );

  const privileged = bus.createScopedCapability(
    makeManifest("guard-plugin", { permissions: ["ai.context", "ai.intercept"] }),
    scope,
  )!;

  // Throwing inside a tool guard must Fail-Closed (`deny`), never Fail-Open
  const disposeCrashGuard = privileged.interceptToolCall(() => {
    throw Object.assign(new Error("Guard invariant broken"), { code: "ERR_TABLETOP_SECRET" });
  });
  const denied = await bus.evaluateToolCall({
    channel: "voice",
    toolName: "reveal_roles",
    approvalMode: "yolo",
    arguments: {},
  });
  assert.equal(denied?.decision, "deny");
  if (denied?.decision === "deny") {
    assert.equal(denied.code, "ERR_TABLETOP_SECRET");
    assert.match(denied.reason, /guard-plugin:ai\.interceptToolCall/);
  }
  disposeCrashGuard();

  // Waterfall timeout isolation: slow assembler (>80ms) is skipped without blocking or double-running fast downstream assembler
  const skipped: Array<{ pluginId: string; stage: string }> = [];
  let downstreamCalls = 0;

  privileged.useTurnAssembler(async (_draft, signal, _next) => {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 250);
      signal.addEventListener("abort", () => {
        clearTimeout(timer);
        resolve();
      });
    });
    return _next(_draft);
  });

  const fastCap = bus.createScopedCapability(
    makeManifest("fast-plugin", { permissions: ["ai.context"] }),
    scope,
  )!;
  fastCap.useTurnAssembler(async (draft, _signal, next) => {
    downstreamCalls += 1;
    return next({
      ...draft,
      contextBlocks: [
        ...draft.contextBlocks,
        { pluginId: "fast-plugin", priority: 10, text: "Front camera sees Alice smiling." },
      ],
    });
  });

  const startedAt = Date.now();
  const assembled = await bus.assembleTurn({
    channel: "voice",
    userText: "Who is in front of you?",
    budgetMs: 50,
    onAssemblerSkipped: (info) => skipped.push({ pluginId: info.pluginId, stage: info.stage }),
  });
  const elapsed = Date.now() - startedAt;

  assert.ok(elapsed < 200, `Expected voice waterfall to finish within budget, took ${elapsed}ms`);
  assert.equal(downstreamCalls, 1);
  assert.equal(skipped.length, 1);
  assert.equal(skipped[0].pluginId, "guard-plugin");
  assert.equal(
    assembled.contextBlocks.some((b) => b.text.includes("Alice smiling")),
    true,
  );

  await scope.dispose();
});

test("PluginHost handles 3-tier A->B->C wake-up, #private service proxies, ensureStarted races, and offline configure", async () => {
  const db = new DatabaseSync(":memory:");

  class PrivateCounterService {
    #secretCount = 41;
    increment(): number {
      this.#secretCount += 1;
      return this.#secretCount;
    }
  }

  let finishSlowStart!: () => void;
  const pluginA: PluginDefinition<{ note: string }, never> = {
    manifest: makeManifest("tier-a", {
      provides: [{ id: "svc.a", version: "1.0.0" }],
    }),
    initialState: (storage) => ({ note: storage.get<string>("note") ?? "init" }),
    create: (ctx) => ({
      async configure(values) {
        if (values.note !== undefined) {
          ctx.setState({ note: values.note });
        }
      },
      async start() {
        await new Promise<void>((resolve) => {
          finishSlowStart = resolve;
        });
        if (!ctx.enabled()) return;
        ctx.services.provide("svc.a", new PrivateCounterService());
      },
    }),
  };

  const pluginB: PluginDefinition = {
    manifest: makeManifest("tier-b", {
      provides: [{ id: "svc.b", version: "1.0.0" }],
      dependencies: [{ service: "svc.a", versionRange: "^1.0.0" }],
    }),
    initialState: () => ({}),
    create: (ctx) => ({
      async start() {
        const a = ctx.services.get<PrivateCounterService>("svc.a");
        const val = a.increment();
        ctx.services.provide("svc.b", { doubled: () => val * 2 });
      },
    }),
  };

  const pluginC: PluginDefinition<{ result: number }, never> = {
    manifest: makeManifest("tier-c", {
      dependencies: [{ service: "svc.b", versionRange: "^1.0.0" }],
    }),
    initialState: () => ({ result: 0 }),
    create: (ctx) => ({
      async start() {
        const b = ctx.services.get<{ doubled: () => number }>("svc.b");
        ctx.setState({ result: b.doubled() });
      },
    }),
  };

  const host = new PluginHost(db, [pluginC, pluginB, pluginA]);
  try {
    // Offline configure when disabled must persist and update state without throwing ERR_PLUGIN_DISABLED
    await host.setEnabled("tier-a", false);
    const savedDisabled = await host.configure("tier-a", false, { note: "saved-while-disabled" });
    assert.equal(savedDisabled.enabled, false);
    assert.equal(savedDisabled.state.note, "saved-while-disabled");

    // Re-enabling tier-a while slow start runs, then racing setEnabled(false) must serialize cleanly
    const enablePromise = host.setEnabled("tier-a", true);
    await new Promise((resolve) => setImmediate(resolve));
    const disablePromise = host.setEnabled("tier-a", false);
    finishSlowStart();
    await enablePromise;
    await disablePromise;
    assert.equal(host.snapshot("tier-a").lifecycle, "stopped");
    assert.equal(host.snapshot("tier-b").lifecycle, "waiting_dependency");
    assert.equal(host.snapshot("tier-c").lifecycle, "waiting_dependency");

    // Enabling tier-a to completion wakes the entire 3-tier chain A -> B -> C before setEnabled resolves
    const enableAgain = host.setEnabled("tier-a", true);
    await new Promise((resolve) => setImmediate(resolve));
    finishSlowStart();
    await enableAgain;

    assert.equal(host.snapshot("tier-a").lifecycle, "active");
    assert.equal(host.snapshot("tier-b").lifecycle, "active");
    assert.equal(host.snapshot("tier-c").lifecycle, "active");
    assert.equal(host.snapshot("tier-c").state.result, 84);
  } finally {
    await host.close();
    db.close();
  }
});

test("DualLoopAiBus enforces monotonic tool guard severity and stage_persona idle isolation", async () => {
  let activeStagePlugin: string | null = null;
  const scope = createEffectScope("plugin:bus", "bus");
  const bus = new DualLoopAiBus(() => activeStagePlugin);

  const p1 = bus.createScopedCapability(
    makeManifest("allow-plugin", { permissions: ["ai.context", "ai.intercept"] }),
    scope,
  )!;
  const p2 = bus.createScopedCapability(
    makeManifest("ask-plugin", { permissions: ["ai.context", "ai.intercept"] }),
    scope,
  )!;

  // Upstream "allow" must NOT skip downstream "ask"
  p1.interceptToolCall(() => ({ decision: "allow" }));
  p2.interceptToolCall(() => ({ decision: "ask", promptPayload: { operation: "codex_exec" } }));

  const decision = await bus.evaluateToolCall({
    channel: "task",
    toolName: "codex_exec",
    approvalMode: "ask",
    arguments: {},
  });
  assert.equal(decision?.decision, "ask");

  // stage_persona must NOT leak when no stage plugin is in the foreground (`activeStagePlugin === null`)
  p1.usePersonaOverlay({ mode: "stage_persona", instructions: "You are the Tabletop Judge." });
  p2.usePersonaOverlay({ mode: "append_rules", instructions: "Always speak politely." });

  assert.equal(bus.renderAmbientInstructions().includes("Tabletop Judge"), false);
  assert.equal(bus.renderAmbientInstructions().includes("Always speak politely."), true);

  // Entering foreground stage activates stage_persona and places it ahead of background overlays
  activeStagePlugin = "allow-plugin";
  const draft = await bus.assembleTurn({ channel: "task", userText: "Start game" });
  assert.equal(draft.contextBlocks[0]?.pluginId, "allow-plugin");
  assert.equal(draft.contextBlocks[0]?.text, "You are the Tabletop Judge.");
  assert.equal(draft.contextBlocks[1]?.pluginId, "ask-plugin");

  await scope.dispose();
});

test("PluginHost enforces builtinCore always-enabled boot recovery and rejects disabling via setEnabled or configure", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE IF NOT EXISTS plugin_installations (
      id TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL,
      installed_version TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'builtin',
      updated_at INTEGER NOT NULL
    )
  `);
  db.prepare(
    `INSERT INTO plugin_installations (id, enabled, installed_version, source, updated_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run("core-vision", 0, "1.0.0", "builtin", new Date().toISOString());

  const coreDef: PluginDefinition = {
    manifest: makeManifest("core-vision", {
      version: "1.1.0",
      builtinCore: true,
      activation: "startup",
    }),
    initialState: () => ({ note: "" }),
    create: (ctx) => ({
      async start() {},
      async configure(values) {
        ctx.setState({ note: values.note ?? "" });
      },
    }),
  };

  const host = new PluginHost(db, [coreDef]);
  try {
    await host.startStartupPlugins();
    const booted = host.snapshot("core-vision");
    assert.equal(booted.enabled, true);
    assert.equal(booted.lifecycle, "active");

    await assert.rejects(
      () => host.setEnabled("core-vision", false),
      (err: unknown) =>
        err instanceof PluginKernelError &&
        err.code === "ERR_PLUGIN_CORE_CANNOT_DISABLE" &&
        err.stage === "plugin_host.set_enabled",
    );
    await assert.rejects(
      () => host.configure("core-vision", false, { note: "bad" }),
      (err: unknown) =>
        err instanceof PluginKernelError &&
        err.code === "ERR_PLUGIN_CORE_CANNOT_DISABLE" &&
        err.stage === "plugin_host.configure",
    );

    const configured = await host.configure("core-vision", true, { note: "kept-enabled" });
    assert.equal(configured.enabled, true);
    assert.equal(configured.lifecycle, "active");
    assert.equal(configured.state.note, "kept-enabled");
  } finally {
    await host.close();
    db.close();
  }
});

