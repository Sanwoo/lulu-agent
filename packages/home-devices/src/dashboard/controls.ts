import type {
  ApplianceCapabilities,
  ApplianceControlPrimitive,
  ApplianceIconKind,
  RawHomeEntityRecord,
} from "../types.js";
import { buildActionTriggers, classifyAppliance, cleanGangLabel, findPrimaryPowerEntity } from "./appliance.js";
import { buildCycleTaskCapability } from "./cycle.js";
import {
  SOURCE_LABELS,
  formatConciseCardDisplayName,
  translateControlLabel,
  translateOptionLabel,
  translateSwitchLabel,
} from "./labels.js";
import {
  entityLabelText,
  isEntityOnline,
  normalizeCelsius,
  numericState,
  stringState,
} from "./state.js";
import { extractTelemetry } from "./telemetry.js";
import { text, type HomeLang } from "./text.js";
import { buildVacuumCapability } from "./vacuum.js";

/** 把能力对象展开为 UI 控制原语列表。 */
export function buildUnifiedControls(
  icon: ApplianceIconKind,
  capabilities: ApplianceCapabilities,
  deviceRecords: RawHomeEntityRecord[],
  lang: HomeLang = "zh-CN",
): ApplianceControlPrimitive[] {
  const controls: ApplianceControlPrimitive[] = [];
  // 同一实体可能同时来自电源、模式与辅助开关能力；按实体与角色去重，避免 UI 出现重复控制。
  const usedEntityKeys = new Set<string>();

  if (capabilities.power) {
    controls.push({
      kind: "toggle",
      id: `${capabilities.power.entityId}:power`,
      label: text(lang, "电源开关", "Power"),
      entityId: capabilities.power.entityId,
      domain: capabilities.power.domain,
      serviceOn: "turn_on",
      serviceOff: "turn_off",
      isOn: capabilities.power.isOn,
      controllable: capabilities.power.controllable,
      role: "primary_power",
    });
    usedEntityKeys.add(`${capabilities.power.entityId}:toggle`);
  }

  if (capabilities.multiGang) {
    for (const ch of capabilities.multiGang.channels) {
      controls.push({
        kind: "toggle",
        id: ch.id,
        label: ch.label,
        entityId: ch.entityId,
        domain: ch.domain,
        serviceOn: "turn_on",
        serviceOff: "turn_off",
        isOn: ch.isOn,
        controllable: ch.controllable,
        role: "channel",
      });
      usedEntityKeys.add(`${ch.entityId}:toggle`);
    }
  }

  if (capabilities.thermostat) {
    const t = capabilities.thermostat;
    controls.push({
      kind: "range",
      id: "thermostat",
      label: icon === "kettle" ? text(lang, "保温温度", "Keep-warm temp") : text(lang, "目标温度", "Target temp"),
      entityId: t.entityId,
      domain: t.domain,
      service: t.domain === "climate" ? "set_temperature" : "set_value",
      parameterKey: t.domain === "climate" ? "temperature" : "value",
      value: t.targetTemp,
      min: t.minTemp,
      max: t.maxTemp,
      step: t.step,
      unit: t.unit,
      controllable: t.controllable,
    });
    usedEntityKeys.add(`${t.entityId}:range`);
  }

  if (capabilities.dimmer) {
    const d = capabilities.dimmer;
    if (d.brightnessPercent !== undefined || d.controllable) {
      controls.push({
        kind: "range",
        id: "brightness",
        label: text(lang, "亮度", "Brightness"),
        entityId: d.entityId,
        domain: "light",
        service: "turn_on",
        parameterKey: "brightness_pct",
        value: d.brightnessPercent ?? 100,
        min: 1,
        max: 100,
        step: 1,
        unit: "%",
        controllable: d.controllable,
      });
    }
    if (d.colorTempKelvin !== undefined) {
      const [minK, maxK] = d.colorTempRange ?? [2700, 6500];
      controls.push({
        kind: "range",
        id: "color_temp",
        label: text(lang, "色温", "Color temp"),
        entityId: d.entityId,
        domain: "light",
        service: "turn_on",
        parameterKey: "color_temp_kelvin",
        value: d.colorTempKelvin,
        min: minK,
        max: maxK,
        step: 100,
        unit: "K",
        controllable: d.controllable,
      });
    }
    usedEntityKeys.add(`${d.entityId}:range`);
  }

  if (capabilities.modeBar) {
    const m = capabilities.modeBar;
    controls.push({
      kind: "choice",
      id: "mode",
      label: icon === "light" || icon === "desk_lamp" ? text(lang, "灯光场景", "Light scene") : text(lang, "工作模式", "Mode"),
      entityId: m.entityId,
      domain: m.domain,
      service: m.service,
      parameterKey: m.parameterKey,
      currentValue: m.currentMode,
      currentLabel: m.currentLabel,
      options: m.options,
      controllable: m.controllable,
    });
    usedEntityKeys.add(`${m.entityId}:${m.parameterKey}`);
  }

  if (capabilities.fanLevel) {
    const f = capabilities.fanLevel;
    controls.push({
      kind: "choice",
      id: "fan_level",
      label: text(lang, "风速档位", "Fan level"),
      entityId: f.entityId,
      domain: f.domain,
      service: f.service,
      parameterKey: f.parameterKey,
      currentValue: f.currentMode,
      currentLabel: f.currentLabel,
      options: f.options,
      controllable: f.controllable,
    });
    usedEntityKeys.add(`${f.entityId}:${f.parameterKey}`);
  }

  if (capabilities.vacuum?.mopModeBar) {
    const mop = capabilities.vacuum.mopModeBar;
    controls.push({
      kind: "choice",
      id: "mop_mode",
      label: text(lang, "拖地水量", "Mop water"),
      entityId: mop.entityId,
      domain: mop.domain,
      service: mop.service,
      parameterKey: mop.parameterKey,
      currentValue: mop.currentMode,
      currentLabel: mop.currentLabel,
      options: mop.options,
      controllable: mop.controllable,
    });
    usedEntityKeys.add(`${mop.entityId}:${mop.parameterKey}`);
  }

  if (capabilities.visionStream?.modeSelectors) {
    for (const sel of capabilities.visionStream.modeSelectors) {
      const c = sel.capability;
      if (usedEntityKeys.has(`${c.entityId}:${c.parameterKey}`)) continue;
      controls.push({
        kind: "choice",
        id: sel.id,
        label: sel.label,
        entityId: c.entityId,
        domain: c.domain,
        service: c.service,
        parameterKey: c.parameterKey,
        currentValue: c.currentMode,
        currentLabel: c.currentLabel,
        options: c.options,
        controllable: c.controllable,
      });
      usedEntityKeys.add(`${c.entityId}:${c.parameterKey}`);
    }
  }

  // Additional writable select entities (e.g. horizontal_swing_included_angle, led_light)
  for (const r of deviceRecords) {
    if (r.domain !== "select") continue;
    if (usedEntityKeys.has(`${r.entity_id}:option`)) continue;
    const labelHint = entityLabelText(r);
    if (/appearance[_-\s]*color|外观颜色/i.test(labelHint)) continue;
    const rawOpts = Array.isArray(r.snapshot?.attributes?.options)
      ? (r.snapshot?.attributes?.options as string[])
      : [];
    if (rawOpts.length === 0) continue;
    const cur = stringState(r) ?? String(rawOpts[0]);
    controls.push({
      kind: "choice",
      id: `${r.entity_id}:option`,
      label: translateControlLabel(r, text(lang, "档位调节", "Gear"), lang),
      entityId: r.entity_id,
      domain: "select",
      service: "select_option",
      parameterKey: "option",
      currentValue: cur,
      currentLabel: translateOptionLabel(cur, labelHint, lang),
      options: rawOpts.map((o) => ({
        value: String(o),
        label: translateOptionLabel(String(o), labelHint, lang),
      })),
      controllable: r.supported_features.includes("select_option"),
    });
    usedEntityKeys.add(`${r.entity_id}:option`);
  }

  // Additional writable number entities (e.g. favorite_level, target_humidity, delay_off_time, volume)
  for (const r of deviceRecords) {
    if (r.domain !== "number") continue;
    if (usedEntityKeys.has(`${r.entity_id}:range`)) continue;
    if (!r.supported_features.includes("set_value")) continue;
    const labelHint = entityLabelText(r);
    if (icon === "kettle" && capabilities.thermostat && /\btarget[_-\s]*temperature\b/i.test(labelHint)) {
      continue;
    }
    const label = translateControlLabel(r, text(lang, "数值调节", "Value"), lang);
    const val = numericState(r);
    const rawMin =
      typeof r.snapshot?.attributes?.min === "number"
        ? (r.snapshot.attributes.min as number)
        : r.allowed_range?.value?.[0] ?? 0;
    const rawMax =
      typeof r.snapshot?.attributes?.max === "number"
        ? (r.snapshot.attributes.max as number)
        : r.allowed_range?.value?.[1] ?? 100;
    const step = typeof r.snapshot?.attributes?.step === "number" ? (r.snapshot.attributes.step as number) : 1;
    const isFeedingPortion = /target[_-\s]*feeding[_-\s]*measure|feeding[_-\s]*measure|出粮份数|投喂份数/i.test(labelHint);
    const min = isFeedingPortion ? Math.max(1, rawMin) : rawMin;
    const max = isFeedingPortion ? Math.min(30, Math.max(min, rawMax)) : rawMax;
    const rawUnit = String(r.snapshot?.attributes?.unit_of_measurement ?? "").trim();
    const normalizedUnit = isFeedingPortion
      ? text(lang, "份", "portion")
      : /rinsh[_-\s]*times|rinse[_-\s]*times|漂洗次数/i.test(labelHint)
        ? text(lang, "次", "times")
        : /^minutes$/i.test(rawUnit)
          ? text(lang, "分钟", "min")
          : /^hours$/i.test(rawUnit)
            ? text(lang, "小时", "h")
            : /^seconds$/i.test(rawUnit)
              ? text(lang, "秒", "s")
              : /^none$/i.test(rawUnit)
                ? ""
                : rawUnit || (/temperature|温度|保温|沸点/i.test(labelHint) ? "°C" : "");
    controls.push({
      kind: "range",
      id: `${r.entity_id}:range`,
      label,
      entityId: r.entity_id,
      domain: "number",
      service: "set_value",
      parameterKey: "value",
      value: Math.min(max, Math.max(min, val ?? min)),
      min,
      max,
      step,
      ...(normalizedUnit ? { unit: normalizedUnit } : {}),
      controllable: true,
    });
    usedEntityKeys.add(`${r.entity_id}:range`);
  }

  // HA Fan oscillate toggle if supported on fan entity
  const fanRec = deviceRecords.find((r) => r.domain === "fan");
  if (fanRec && fanRec.supported_features.includes("oscillate")) {
    const osc = Boolean(fanRec.snapshot?.attributes?.oscillating);
    controls.push({
      kind: "toggle",
      id: `${fanRec.entity_id}:oscillate`,
      label: text(lang, "左右摆风", "Horizontal swing"),
      entityId: fanRec.entity_id,
      domain: "fan",
      serviceOn: "oscillate",
      serviceOff: "oscillate",
      serviceDataOn: { oscillating: true },
      serviceDataOff: { oscillating: false },
      isOn: osc,
      controllable: true,
      role: "swing",
    });
  }

  if (capabilities.auxiliaryToggles) {
    for (const t of capabilities.auxiliaryToggles) {
      if (usedEntityKeys.has(`${t.entityId}:toggle`)) continue;
      controls.push({
        kind: "toggle",
        id: t.id,
        label: t.label,
        entityId: t.entityId,
        domain: t.domain,
        serviceOn: "turn_on",
        serviceOff: "turn_off",
        isOn: t.isOn,
        controllable: t.controllable,
        role: /摆风|扫风|摇头|swing/i.test(t.label) ? "swing" : "feature",
      });
      usedEntityKeys.add(`${t.entityId}:toggle`);
    }
  }

  if (capabilities.visionStream?.featureToggles) {
    for (const t of capabilities.visionStream.featureToggles) {
      if (usedEntityKeys.has(`${t.entityId}:toggle`)) continue;
      controls.push({
        kind: "toggle",
        id: t.id,
        label: t.label,
        entityId: t.entityId,
        domain: t.domain,
        serviceOn: "turn_on",
        serviceOff: "turn_off",
        isOn: t.isOn,
        controllable: t.controllable,
        role: "feature",
      });
      usedEntityKeys.add(`${t.entityId}:toggle`);
    }
  }

  if (capabilities.actions) {
    for (const a of capabilities.actions) {
      controls.push({
        kind: "action",
        id: a.id,
        label: a.label,
        entityId: a.entityId,
        domain: a.domain,
        service: a.service,
        serviceData: a.serviceData,
        tone: a.tone,
        iconKey: a.iconKey,
      });
    }
  }

  if (capabilities.visionStream?.ptzActions) {
    for (const a of capabilities.visionStream.ptzActions) {
      controls.push({
        kind: "action",
        id: a.id,
        label: a.label,
        entityId: a.entityId,
        domain: a.domain,
        service: a.service,
        serviceData: a.serviceData,
        tone: a.tone,
        iconKey: a.iconKey,
      });
    }
  }

  for (const m of capabilities.telemetry) {
    controls.push({
      kind: "metric",
      id: `metric:${m.key}`,
      label: m.label,
      value: m.value,
      numericValue: m.numericValue,
      unit: m.unit,
      badge: m.badge,
    });
  }

  return controls;
}
