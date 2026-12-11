import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { HomeRuntime } from "../../business/home/runtime.js";
import { createHomeTools } from "../../business/home/tools.js";
import { createVoiceHomeTools, VoiceHomeReferences } from "../../business/voice/tools/home.js";

for (const stage of ["write", "readback"] as const) {
  test(`home tools preserve ${stage} HTTP failure through the runtime and SQLite evidence`, async () => {
    let writes = 0;
    const now = new Date().toISOString();
    const state = { entity_id: "light.hall", state: "off", attributes: {
      friendly_name: "大厅台灯", brightness: 1, supported_color_modes: ["brightness"],
    }, last_changed: now, last_updated: now };
    const slots = new Map<string, string>();
    const home = new HomeRuntime({
      vault: { get: key => slots.get(key) ?? "", set: (key, value) => { slots.set(key, value); }, remove: key => { slots.delete(key); } },
      registry: async () => new Map([["light.hall", { device_id: "lamp", device_name: "大厅台灯", room: "大厅" }]]),
      fetch: async (input) => {
        const url = String(input);
        if (url.includes("/services/")) {
          writes++;
          return stage === "write" ? new Response("fixture-token", { status: 403 }) : new Response("[]");
        }
        if (writes && stage === "readback") return new Response("fixture-token", { status: 503 });
        return new Response(JSON.stringify(url.endsWith("/states") ? [state] : state));
      },
    });
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE home_action_evidence (request_id TEXT PRIMARY KEY, task_id TEXT, evidence TEXT NOT NULL)");
    try {
      await home.configure({ mode: "external_ha", haUrl: "https://fixture.invalid", haToken: "fixture-token" });
      const connection = await home.connect();
      const tools = createHomeTools({ home, database: db, getActiveTaskId: () => "task-lamp" });
      const list = tools.find(tool => tool.name === "list_home_devices")!;
      const listedResult = await list.execute("call-list", { query: "台灯" });
      const inventory = JSON.parse(listedResult.content.find(item => item.type === "text")!.text) as {
        devices: Array<{ applianceId: string; controls: Array<{ controlId: string }> }>;
      };
      const device = inventory.devices.find(item => item.controls.some(control => control.controlId === "brightness"))!;
      const tool = tools.find(tool => tool.name === "control_home_device")!;
      const result = await tool.execute(`call-${stage}`, {
        connectionId: connection.connectionId, applianceId: device.applianceId, controlId: "brightness", value: 255,
      });
      const outcome = JSON.parse(result.content.find(item => item.type === "text")!.text);
      assert.equal(outcome.receipt.reason_code, stage === "write" ? "ha_http_403" : "ha_http_503");
      assert.equal(outcome.receipt.diagnostics.stage, stage);
      assert.equal(outcome.receipt.diagnostics.write_acknowledged, stage === "readback");
      assert.equal(writes, 1);
      if (stage === "write") assert.match(outcome.instruction, /指令写入未确认成功/);
      const saved = JSON.parse(String(db.prepare("SELECT evidence FROM home_action_evidence").get()!.evidence));
      assert.deepEqual(saved.receipt, outcome.receipt);
      assert.ok(!JSON.stringify(saved).includes("fixture-token"));

      const count = () => Number(db.prepare("SELECT COUNT(*) AS count FROM home_action_evidence").get()!.count);
      const beforeInvalid = count();
      const invalid = await tool.execute("call-invalid", {
        connectionId: connection.connectionId, applianceId: "missing", controlId: "brightness", value: 1,
      });
      const invalidFailure = JSON.parse(invalid.content.find(item => item.type === "text")!.text).failure;
      assert.equal(invalidFailure.stage, "home.target_resolution");
      assert.equal(invalidFailure.code, "home_appliance_not_found");
      assert.equal(count(), beforeInvalid);

      const replay = await tool.execute(`call-${stage}`, {
        connectionId: connection.connectionId, applianceId: device.applianceId, controlId: "brightness", value: 255,
      });
      const replayFailure = JSON.parse(replay.content.find(item => item.type === "text")!.text).failure;
      assert.equal(replayFailure.code, "home_duplicate_request");
      assert.equal(writes, 1);
    } finally { home.close(); db.close(); }
  });
}

test("voice controls the named lamp or the exact selected candidate", async () => {
  const now = new Date().toISOString();
  const states = [
    { entity_id: "light.hall", state: "on", attributes: { friendly_name: "台灯 · 开关", supported_color_modes: ["brightness"] }, last_changed: now, last_updated: now },
    { entity_id: "select.hall_mode", state: "warm", attributes: { friendly_name: "台灯 · 模式" }, last_changed: now, last_updated: now },
    { entity_id: "light.study", state: "on", attributes: { friendly_name: "台灯" }, last_changed: now, last_updated: now },
  ];
  const metadata = new Map([
    ["light.hall", { device_id: "hall-lamp", device_name: "台灯", room: "测试的家 大厅" }],
    ["select.hall_mode", { device_id: "hall-lamp", device_name: "台灯", room: "测试的家 大厅" }],
    ["light.study", { device_id: "study-lamp", device_name: "台灯", room: "书房" }],
  ]);
  const writes: string[] = [];
  const serviceData: Array<Record<string, unknown>> = [];
  const slots = new Map<string, string>();
  const home = new HomeRuntime({
    vault: { get: key => slots.get(key) ?? "", set: (key, value) => { slots.set(key, value); }, remove: key => { slots.delete(key); } },
    registry: async () => metadata,
    fetch: async (input, options) => {
      const url = String(input);
      if (url.includes("/services/")) {
        const body = JSON.parse(String(options?.body)) as Record<string, unknown>;
        const id = body.entity_id as string;
        writes.push(id);
        serviceData.push(body);
        const state = states.find(state => state.entity_id === id)!;
        state.state = url.endsWith("/turn_off") ? "off" : "on";
        return Response.json([]);
      }
      return Response.json(url.endsWith("/states") ? states : states.find(state => url.endsWith(`/${state.entity_id}`)));
    },
  });
  try {
    await home.configure({ mode: "external_ha", haUrl: "https://fixture.invalid", haToken: "fixture-token" });
    const references = new VoiceHomeReferences();
    const [list, control] = createVoiceHomeTools(home, "conversation", references);
    const listed = await list.execute({ query: "台灯" });
    assert.ok("devices" in listed);
    const hall = listed.devices.find(device => device.controls.some(control => control.controlId === "light.hall:power"))!;
    const study = listed.devices.find(device => device.controls.some(control => control.controlId === "light.study:power"))!;
    assert.notEqual(hall.applianceId, study.applianceId);

    const direct = await control.execute({
      connectionId: listed.connectionId, applianceId: hall.applianceId,
      controlId: "light.hall:power", value: false,
    }, "named");
    assert.ok("receipt" in direct);
    assert.equal(direct.receipt.status, "verified");
    assert.deepEqual(writes, ["light.hall"]);

    // 语音适配器把字符串目标按能力类型转换：百分比亮度换算成页面使用的 1–255。
    const brightnessOnly = await control.execute({
      connectionId: listed.connectionId, applianceId: hall.applianceId,
      controlId: "brightness", value: "78",
    }, "string-brightness");
    assert.ok("receipt" in brightnessOnly);
    assert.equal(brightnessOnly.target_value, 78);
    assert.deepEqual(serviceData.at(-1), { entity_id: "light.hall", brightness: 199 });

    const selected = await control.execute({
      connectionId: listed.connectionId, applianceId: study.applianceId,
      controlId: "light.study:power", value: false,
    }, "selected");
    assert.ok("receipt" in selected);
    assert.equal(selected.receipt.status, "verified");
    assert.deepEqual(writes, ["light.hall", "light.hall", "light.study"]);

    await home.connect();
    await assert.rejects(
      control.execute({
        connectionId: listed.connectionId, applianceId: study.applianceId,
        controlId: "light.study:power", value: true,
      }, "stale"),
      { code: "home_connection_changed", stage: "home.target_resolution" },
    );
    const next = await list.execute({ query: "台灯" });
    assert.notEqual(next.connectionId, listed.connectionId);
    assert.deepEqual(writes, ["light.hall", "light.hall", "light.study"]);

    await home.configure({ mode: "external_ha", enabledSources: { external_ha: true, simulation: true } });
    const simulated = await list.execute({ query: "大厅空调" });
    assert.equal(simulated.simulation, false);
    assert.ok(simulated.devices.length);
    assert.ok(simulated.devices.some(device => device.simulation && device.name === "大厅空调"));
    assert.ok(simulated.devices.every(device => device.simulation === (device.source === "simulation")));
  } finally {
    home.close();
  }
});

test("connection and multi-source read failures retain upstream details without hiding healthy devices", async () => {
  let fail = true;
  const slots = new Map<string, string>(), cache = new Map<string, string>();
  const now = new Date().toISOString();
  const state = { entity_id: "light.hall", state: "off", attributes: { friendly_name: "大厅台灯" }, last_changed: now, last_updated: now };
  const home = new HomeRuntime({
    vault: { get: key => slots.get(key) ?? "", set: (key, value) => { slots.set(key, value); }, remove: key => { slots.delete(key); } },
    cache: { get: key => cache.get(key) ?? null, set: (key, value) => { cache.set(key, value); }, remove: key => { cache.delete(key); } },
    registry: async () => new Map([["light.hall", { device_id: "lamp", device_name: "大厅台灯" }]]),
    fetch: async () => fail ? new Response("fixture-token", { status: 503 }) : new Response(JSON.stringify([state])),
  });
  try {
    await home.configure({ mode: "external_ha", haUrl: "https://fixture.invalid", haToken: "fixture-token" });
    const unavailable = await home.list();
    assert.equal(unavailable.error, "ha_http_503");
    assert.match(JSON.stringify(unavailable.diagnostics), /"http_status":503/);
    fail = false;
    await home.connect();
    await home.dashboard();
    fail = true;
    await home.dashboard();
    const single = JSON.parse(cache.get("dashboard-v1")!);
    assert.equal(single.records[0].snapshot.attributes.read_error.http_status, 503);
    assert.equal(home.connection().sources?.external_ha.error, "ha_http_503");
    fail = false;
    await home.dashboard();
    assert.equal(home.connection().sources?.external_ha.error, null);
    fail = true;
    await home.configure({ mode: "external_ha", enabledSources: { external_ha: true, simulation: true, direct_miot: false } });
    const partial = await home.connect();
    assert.equal(partial.sources?.external_ha.error, "ha_http_503");
    assert.match(JSON.stringify(partial.sources?.external_ha.diagnostics), /"http_status":503/);
    fail = false;
    await home.connect();
    await home.dashboard();
    fail = true;
    const dashboard = await home.dashboard();
    const saved = JSON.parse(cache.get("dashboard-v1")!);
    const lamps = saved.records.filter((record: { entity_id: string }) => record.entity_id === "light.hall");
    assert.equal(lamps.length, 1);
    assert.equal(lamps[0].snapshot.attributes.read_error.http_status, 503);
    assert.ok(dashboard.totalAppliances > 1);
    assert.equal(home.connection().sources?.external_ha.error, "ha_http_503");
    fail = false;
    await home.dashboard();
    assert.equal(home.connection().sources?.external_ha.error, null);
  } finally { home.close(); }
});

test("an old source read cannot overwrite a newer connection's status", async () => {
  let hold = false;
  let finish!: (value: Response) => void, started!: () => void;
  const pending = new Promise<void>(resolve => { started = resolve; });
  const now = new Date().toISOString();
  const state = { entity_id: "light.hall", state: "off", attributes: { friendly_name: "大厅台灯" }, last_changed: now, last_updated: now };
  const slots = new Map<string, string>();
  const home = new HomeRuntime({
    vault: { get: key => slots.get(key) ?? "", set: (key, value) => { slots.set(key, value); }, remove: key => { slots.delete(key); } },
    registry: async () => new Map([["light.hall", { device_id: "lamp", device_name: "大厅台灯" }]]),
    fetch: async () => hold ? new Promise<Response>(resolve => { finish = resolve; started(); }) : new Response(JSON.stringify([state])),
  });
  try {
    await home.configure({ mode: "external_ha", haUrl: "https://fixture.invalid", haToken: "fixture-token", enabledSources: { external_ha: true, simulation: true } });
    await home.connect();
    hold = true;
    const old = home.dashboard();
    await pending;
    hold = false;
    await home.connect();
    finish(new Response("old request failed", { status: 503 }));
    await assert.rejects(old, /home_connection_changed/);
    assert.equal(home.connection().sources?.external_ha.healthy, true);
    assert.equal(home.connection().sources?.external_ha.error, null);
  } finally { home.close(); }
});
