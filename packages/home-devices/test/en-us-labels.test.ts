import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildHomeDashboardModel,
  createSimulationRawRecords,
  resolveApplianceCardView,
  type HomeAppliance,
} from "../src/index.js";

const HAN = /[\p{Script=Han}]/u;
const assertEnglish = (value: string | undefined, path: string) => {
  assert.ok(!value || !HAN.test(value), `${path} still contains Chinese: ${value}`);
};

function assertGeneratedLabelsEnglish(appliance: HomeAppliance) {
  const caps = appliance.capabilities;
  assertEnglish(appliance.sourceLabel, `${appliance.id}.sourceLabel`);
  assertEnglish(appliance.statusBadge, `${appliance.id}.statusBadge`);
  assertEnglish(appliance.conciseSubtitle, `${appliance.id}.conciseSubtitle`);

  for (const bar of [caps.modeBar, caps.fanLevel, caps.vacuum?.mopModeBar]) {
    if (!bar) continue;
    assertEnglish(bar.currentLabel, `${appliance.id}.bar.currentLabel`);
    for (const option of bar.options) assertEnglish(option.label, `${appliance.id}.bar.option`);
  }
  for (const label of caps.cycleTask?.stages ?? []) assertEnglish(label, `${appliance.id}.cycle.stage`);
  assertEnglish(caps.cycleTask?.stageLabel, `${appliance.id}.cycle.stageLabel`);
  assertEnglish(caps.cycleTask?.recipeLabel, `${appliance.id}.cycle.recipeLabel`);
  assertEnglish(caps.cycleTask?.subStatus, `${appliance.id}.cycle.subStatus`);

  assertEnglish(caps.vacuum?.statusLabel, `${appliance.id}.vacuum.statusLabel`);
  assertEnglish(caps.vacuum?.chargingLabel, `${appliance.id}.vacuum.chargingLabel`);
  for (const consumable of caps.vacuum?.consumables ?? []) {
    assertEnglish(consumable.label, `${appliance.id}.vacuum.consumable`);
  }

  const vision = caps.visionStream;
  assertEnglish(vision?.statusText, `${appliance.id}.vision.statusText`);
  assertEnglish(vision?.lastMotionText, `${appliance.id}.vision.lastMotionText`);
  assertEnglish(vision?.storageStatusText, `${appliance.id}.vision.storageStatusText`);
  for (const selector of vision?.modeSelectors ?? []) {
    assertEnglish(selector.label, `${appliance.id}.vision.selector`);
    for (const option of selector.capability.options) assertEnglish(option.label, `${appliance.id}.vision.selector.option`);
  }
  for (const toggle of vision?.featureToggles ?? []) assertEnglish(toggle.label, `${appliance.id}.vision.toggle`);
  for (const action of vision?.ptzActions ?? []) assertEnglish(action.label, `${appliance.id}.vision.action`);

  assertEnglish(caps.securityEvents?.lockState, `${appliance.id}.security.lockState`);
  for (const event of caps.securityEvents?.events ?? []) assertEnglish(event.label, `${appliance.id}.security.event`);

  for (const action of caps.actions ?? []) assertEnglish(action.label, `${appliance.id}.action`);
  for (const toggle of caps.auxiliaryToggles ?? []) assertEnglish(toggle.label, `${appliance.id}.auxiliary`);
  for (const metric of caps.telemetry) {
    assertEnglish(metric.label, `${appliance.id}.telemetry.label`);
    assertEnglish(metric.value, `${appliance.id}.telemetry.value`);
    assertEnglish(metric.badge, `${appliance.id}.telemetry.badge`);
  }
  const channelIds = new Set(caps.multiGang?.channels.map((channel) => channel.id) ?? []);
  for (const control of caps.controls ?? []) {
    // 多键开关的通道名会保留用户灯名，这里只检查生成型控制文案。
    if (control.kind === "toggle" && channelIds.has(control.id)) continue;
    assertEnglish(control.label, `${appliance.id}.control.label`);
    if (control.kind === "choice") {
      assertEnglish(control.currentLabel, `${appliance.id}.control.currentLabel`);
      for (const option of control.options) assertEnglish(option.label, `${appliance.id}.control.option`);
    }
    if (control.kind === "metric") assertEnglish(control.value, `${appliance.id}.control.value`);
  }
}

describe("@lulu/home-devices: generated labels follow en-US", () => {
  it("keeps zh-CN status text unchanged and emits English generated status/labels", () => {
    const records = createSimulationRawRecords("2026-12-11T00:00:00.000Z");
    const zh = buildHomeDashboardModel(records);
    const en = buildHomeDashboardModel(records, undefined, "en-US");

    const zhVacuum = zh.allAppliances.find((appliance) => appliance.icon === "vacuum")!;
    assert.equal(zhVacuum.statusBadge, "基站待命");
    assert.equal(zhVacuum.capabilities.vacuum?.chargingLabel, "正在充电");
    const zhCooker = zh.allAppliances.find((appliance) => appliance.icon === "cooker")!;
    assert.equal(zhCooker.statusBadge, "沸腾中");
    assert.equal(zhCooker.capabilities.cycleTask?.recipeLabel, "精煮饭");
    const zhWasher = zh.allAppliances.find((appliance) => appliance.icon === "washer")!;
    assert.equal(zhWasher.statusBadge, "洗涤中");
    const zhSwitch = zh.allAppliances.find((appliance) => appliance.icon === "switch_gang")!;
    assert.equal(zhSwitch.statusBadge, "2/3 开启");
    assert.equal(zh.rooms.find((room) => room.name === "大厅")?.navSummary, "26.8°C · 4/7 开启");

    for (const appliance of en.allAppliances) assertGeneratedLabelsEnglish(appliance);
    for (const room of en.rooms) {
      assertEnglish(room.navSummary, `${room.id}.navSummary`);
      for (const metric of room.environment) {
        assertEnglish(metric.label, `${room.id}.environment.label`);
        assertEnglish(metric.value, `${room.id}.environment.value`);
        assertEnglish(metric.badge, `${room.id}.environment.badge`);
      }
    }

    const ac = en.allAppliances.find((appliance) => appliance.icon === "ac")!;
    assert.equal(ac.statusBadge, "Cooling 26°C");
    assert.equal(ac.conciseSubtitle, "Cooling · 26°C");
    assert.equal(ac.capabilities.modeBar?.currentLabel, "Cooling");
    assert.deepEqual(
      ac.capabilities.modeBar?.options.map((option) => option.label),
      ["Cooling", "Heating", "Dry", "Auto", "Off"],
    );
    const acView = resolveApplianceCardView(ac, "2x1", "en-US");
    assert.equal(acView.climateBody?.thermostat?.readoutText, "26°C");
    assertEnglish(acView.header.subtitle, "ac.header.subtitle");

    const vacuum = en.allAppliances.find((appliance) => appliance.icon === "vacuum")!;
    assert.equal(vacuum.statusBadge, "Docked");
    assert.equal(vacuum.capabilities.vacuum?.statusLabel, "Docked");
    assert.equal(vacuum.capabilities.vacuum?.chargingLabel, "Charging");
    assert.deepEqual(
      vacuum.capabilities.vacuum?.mopModeBar?.options.map((option) => option.label),
      ["Water level 1", "Water level 2", "Water level 3"],
    );

    const cooker = en.allAppliances.find((appliance) => appliance.icon === "cooker")!;
    assert.equal(cooker.capabilities.cycleTask?.stageLabel, "Boiling");
    assert.equal(cooker.capabilities.cycleTask?.recipeLabel, "Fine cook");

    const camera = en.allAppliances.find((appliance) => appliance.icon === "camera")!;
    assert.equal(camera.capabilities.visionStream?.statusText, "No live stream connected");
    assert.equal(camera.capabilities.visionStream?.lastMotionText, "Motion detection active");
    assert.deepEqual(
      camera.capabilities.visionStream?.modeSelectors?.[0]?.capability.options.map((option) => option.label),
      ["Auto", "Always on", "Off"],
    );

    const lock = en.allAppliances.find((appliance) => appliance.icon === "lock")!;
    assert.equal(lock.statusBadge, "Locked");
    assert.equal(lock.capabilities.securityEvents?.events[0]?.label, "Lock security monitoring");

    const plug = en.allAppliances.find((appliance) => appliance.icon === "plug")!;
    assert.equal(plug.statusBadge, "Enabled");
    assert.equal(plug.conciseSubtitle, "Power on · 42W");
    const feeder = en.allAppliances.find((appliance) => appliance.icon === "feeder")!;
    assert.equal(feeder.conciseSubtitle, "Eaten today 45g");
    const gang = en.allAppliances.find((appliance) => appliance.icon === "switch_gang")!;
    assert.equal(gang.statusBadge, "2/3 on");
    assert.equal(gang.conciseSubtitle, "2 on");
    assert.equal(en.rooms.find((room) => room.name === "大厅")?.navSummary, "26.8°C · 4/7 on");
  });
});
