import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applianceControlCommand,
  type ActionControlPrimitive,
  type ChoiceControlPrimitive,
  type RangeControlPrimitive,
  type ToggleControlPrimitive,
} from "../src/index.js";

test("toggle uses the page's custom on/off service and data", () => {
  const control: ToggleControlPrimitive = {
    kind: "toggle", id: "swing", label: "扫风", entityId: "climate.living", domain: "climate",
    serviceOn: "turn_on", serviceOff: "turn_off",
    serviceDataOn: { swing_mode: "on" }, serviceDataOff: { swing_mode: "off" },
    isOn: false, controllable: true,
  };
  const on = applianceControlCommand(control, true);
  assert.deepEqual(on.command, { entity_id: "climate.living", domain: "climate", service: "turn_on", service_data: { swing_mode: "on" } });
  assert.equal(on.targetValue, true);
  const off = applianceControlCommand(control, false);
  assert.deepEqual(off.command.service_data, { swing_mode: "off" });
  assert.equal(off.targetValue, false);
});

test("range converts light brightness percent to 1-255 and clamps to the step", () => {
  const control: RangeControlPrimitive = {
    kind: "range", id: "brightness", label: "亮度", entityId: "light.hall", domain: "light",
    service: "turn_on", parameterKey: "brightness_pct", value: 100, min: 1, max: 100, step: 10,
    unit: "%", controllable: true,
  };
  const dim = applianceControlCommand(control, 78);
  assert.deepEqual(dim.command, { entity_id: "light.hall", domain: "light", service: "turn_on", service_data: { brightness: 204 } });
  assert.equal(dim.targetValue, 80);
  const clamped = applianceControlCommand(control, 0);
  assert.equal(clamped.targetValue, 1);
  assert.equal(clamped.command.service_data?.brightness, 3);
});

test("color temperature and climate ranges keep their numeric parameter", () => {
  const color: RangeControlPrimitive = {
    kind: "range", id: "color_temp", label: "色温", entityId: "light.hall", domain: "light",
    service: "turn_on", parameterKey: "color_temp_kelvin", value: 4000, min: 2700, max: 6500, step: 100,
    controllable: true,
  };
  const warm = applianceControlCommand(color, 3000);
  assert.deepEqual(warm.command.service_data, { color_temp_kelvin: 3000 });
  const climate: RangeControlPrimitive = {
    kind: "range", id: "thermostat", label: "目标温度", entityId: "climate.living", domain: "climate",
    service: "set_temperature", parameterKey: "temperature", value: 26, min: 16, max: 32, step: 0.5,
    controllable: true,
  };
  const colder = applianceControlCommand(climate, 25.4);
  assert.equal(colder.targetValue, 25.5);
  assert.deepEqual(colder.command.service_data, { temperature: 25.5 });
});

test("choice maps option labels and numeric options through the page conversion", () => {
  const fan: ChoiceControlPrimitive = {
    kind: "choice", id: "fan_level", label: "风速", entityId: "fan.living", domain: "fan",
    service: "set_percentage", parameterKey: "percentage", currentValue: "0", currentLabel: "关闭",
    options: [{ value: "0", label: "关闭" }, { value: "40", label: "二档" }], controllable: true,
  };
  assert.equal(applianceControlCommand(fan, "40").command.service_data?.percentage, 40);
  assert.equal(applianceControlCommand(fan, "二档").targetValue, "40");
  const mode: ChoiceControlPrimitive = {
    kind: "choice", id: "mode", label: "模式", entityId: "climate.living", domain: "climate",
    service: "set_hvac_mode", parameterKey: "hvac_mode", currentValue: "cool", currentLabel: "制冷",
    options: [{ value: "cool", label: "制冷" }, { value: "heat", label: "制热" }], controllable: true,
  };
  assert.equal(applianceControlCommand(mode, "制热").command.service_data?.hvac_mode, "heat");
  assert.throws(() => applianceControlCommand(mode, "送风"), { code: "home_control_value_invalid" });
});

test("actions carry fixed data and read-only metrics cannot be controlled", () => {
  const action: ActionControlPrimitive = {
    kind: "action", id: "vacuum_start", label: "开始清扫", entityId: "vacuum.living", domain: "vacuum",
    service: "start", serviceData: { area: "living" },
  };
  assert.deepEqual(applianceControlCommand(action, undefined).command, {
    entity_id: "vacuum.living", domain: "vacuum", service: "start", service_data: { area: "living" },
  });
  assert.throws(() => applianceControlCommand(
    { kind: "metric", id: "temperature", label: "温度", value: "26", unit: "°C" }, 30,
  ), { code: "unsupported_home_command" });
  assert.throws(() => applianceControlCommand(
    { kind: "toggle", id: "power", label: "电源", entityId: "light.hall", domain: "light", isOn: false, controllable: true },
    "on",
  ), { code: "home_control_value_invalid" });
});
