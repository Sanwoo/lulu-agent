import {
  cleanApplianceDisplayName,
  normalizeRoomName,
} from "../room-normalizer.js";
import {
  getArchetypeDefaultOrder,
  resolveDefaultTileSpan,
} from "../layout-store.js";
import type {
  ApplianceActionTrigger,
  ApplianceCapabilities,
  HomeAppliance,
  HomeLayoutPreferences,
  HomeSourceId,
  ModeOption,
  MultiGangChannel,
  RawHomeEntityRecord,
} from "../types.js";
import { buildActionTriggers, classifyAppliance, cleanGangLabel, findPrimaryPowerEntity } from "./appliance.js";
import { applyClimateCapabilities } from "./climate.js";
import { applyCycleCapabilities } from "./cycle-model.js";
import { applyVisionCapabilities } from "./vision-model.js";
import { buildCycleTaskCapability } from "./cycle.js";
import { buildUnifiedControls } from "./controls.js";
import {
  SOURCE_LABELS,
  formatConciseCardDisplayName,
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

export interface BuiltAppliance {
  appliance: HomeAppliance;
  homeName?: string;
}

/** 把一个设备组折叠成一张卡片；无法构成卡片时返回 undefined。 */
export function buildApplianceModel(input: {
  groupId: string;
  deviceRecords: RawHomeEntityRecord[];
  lang: HomeLang;
  layoutPrefs?: HomeLayoutPreferences;
}): BuiltAppliance | undefined {
  const { groupId, deviceRecords, lang, layoutPrefs } = input;
  // 电源实体最能代表设备级名称、房间和在线状态；缺失时才退回该组第一个实体。
  const primary = findPrimaryPowerEntity(deviceRecords);
  const first = primary ?? deviceRecords[0]!;
  const source: HomeSourceId = first.source ?? "external_ha";
  const sourceLabel = lang === "en-US" ? SOURCE_LABELS[source].en : SOURCE_LABELS[source].zh;

  const rawDeviceName = (first.device_name ?? first.friendly_name ?? first.entity_id).trim();
  const roomInfo = normalizeRoomName(first.room, rawDeviceName, lang);

  const name = cleanApplianceDisplayName(rawDeviceName, roomInfo.room, roomInfo.homeName);
  const displayName = formatConciseCardDisplayName(name, roomInfo.room);
  const model = first.device_model ?? "";
  const { archetype, icon } = classifyAppliance(name, model, deviceRecords);

  const telemetry = extractTelemetry(deviceRecords, icon, groupId, lang);

  // 过滤后不会在房间中留下无法操作的占位卡片。
  // Skip pure diagnostic orphans that have neither controls nor telemetry
  const allDiagnostic = deviceRecords.every(
    (r) => r.entity_category === "diagnostic" || r.entity_category === "config",
  );
  if (allDiagnostic && telemetry.length === 0 && archetype === "sensor_pet" && icon === "sensor") {
    return undefined;
  }

  const capabilities: ApplianceCapabilities = { telemetry };
  // MIoT 设备在线字段比单个实体状态更权威；只有缺失时才根据实体快照推断。
  const observedOnline = deviceRecords.find(
    (r) => typeof r.snapshot?.attributes.miot_device_online === "boolean",
  )?.snapshot?.attributes.miot_device_online as boolean | undefined;
  const explicitOnline = deviceRecords.find((r) => typeof r.online === "boolean")?.online;
  const online = observedOnline ?? (explicitOnline !== false && deviceRecords.some(isEntityOnline));
  let isActive = false;
  let statusBadge = online ? (lang === "en-US" ? "Standby" : "待机") : lang === "en-US" ? "Offline" : "离线";
  let conciseSubtitle = sourceLabel;

  // 1. Multi-gang wall switch
  if (icon === "switch_gang") {
    const gangRecords = deviceRecords.filter(
      (r) =>
        r.domain === "switch" &&
        r.entity_category !== "config" &&
        r.entity_category !== "diagnostic" &&
        !/转无线|无线开关|mode_p_|防闪烁|互锁|指示灯/i.test(entityLabelText(r)) &&
        /左键|中键|右键|键1|键2|键3|left|middle|right|channel_[123]/i.test(entityLabelText(r)),
    );
    const effectiveGangs =
      gangRecords.length > 0 ? gangRecords : deviceRecords.filter((r) => r.domain === "switch").slice(0, 3);
    const channels: MultiGangChannel[] = effectiveGangs.map((r, idx) => ({
      id: r.entity_id,
      label: cleanGangLabel(r, idx, lang),
      entityId: r.entity_id,
      domain: "switch",
      isOn: r.snapshot?.state === "on",
      controllable: r.supported_features.includes("turn_on"),
    }));
    capabilities.multiGang = { channels };
    const onCount = channels.filter((c) => c.isOn).length;
    isActive = onCount > 0;
    statusBadge = text(lang, `${onCount}/${channels.length} 开启`, `${onCount}/${channels.length} on`);
    conciseSubtitle = onCount > 0
      ? text(lang, `已开 ${onCount} 路`, `${onCount} on`)
      : text(lang, "全部关闭", "All off");
  }

  // 2. Primary power capability
  if (
    primary &&
    icon !== "switch_gang" &&
    icon !== "lock" &&
    icon !== "bell" &&
    icon !== "sensor" &&
    icon !== "vacuum" &&
    icon !== "cooker" &&
    icon !== "kettle" &&
    icon !== "feeder" &&
    icon !== "waterer"
  ) {
    const st = String(primary.snapshot?.state ?? "off").toLowerCase();
    const isOn =
      st !== "off" && st !== "idle" && st !== "standby" && st !== "unavailable" && st !== "unknown";
    capabilities.power = {
      entityId: primary.entity_id,
      domain: primary.domain,
      isOn,
      controllable:
        primary.supported_features.includes("turn_on") ||
        primary.supported_features.includes("turn_off"),
    };
    isActive = isOn;
    statusBadge = isOn ? text(lang, "已开启", "Enabled") : text(lang, "已关闭", "Off");
  }

  // 3. Light & Desk Lamp dimmer / scene capability
  if ((icon === "light" || icon === "desk_lamp") && primary) {
    const rawBri = primary.snapshot?.attributes?.brightness;
    const briPct =
      typeof rawBri === "number" && Number.isFinite(rawBri)
        ? Math.max(1, Math.min(100, Math.round((rawBri / 255) * 100)))
        : undefined;
    const rawCt = primary.snapshot?.attributes?.color_temp_kelvin;
    const ctKelvin = typeof rawCt === "number" && Number.isFinite(rawCt) ? Math.round(rawCt) : undefined;
    const ctRange = primary.allowed_range?.color_temp_kelvin;

    if (
      primary.supported_features.includes("brightness") ||
      primary.supported_features.includes("color_temp") ||
      briPct !== undefined
    ) {
      capabilities.dimmer = {
        entityId: primary.entity_id,
        brightnessPercent: briPct,
        colorTempKelvin: ctKelvin,
        colorTempRange: ctRange,
        controllable: primary.supported_features.includes("brightness"),
      };
    }

    const lightSelect = deviceRecords.find(
      (r) => r.domain === "select" && /mode|模式|场景|scene/i.test(entityLabelText(r)),
    );
    if (lightSelect) {
      const rawOpts = Array.isArray(lightSelect.snapshot?.attributes?.options)
        ? (lightSelect.snapshot?.attributes?.options as string[])
        : [];
      if (rawOpts.length > 0) {
        const cur = stringState(lightSelect) ?? String(rawOpts[0]);
        capabilities.modeBar = {
          entityId: lightSelect.entity_id,
          domain: "select",
          service: "select_option",
          parameterKey: "option",
          currentMode: cur,
          currentLabel: translateOptionLabel(cur, icon, lang),
          options: rawOpts.map((o) => ({
            value: String(o),
            label: translateOptionLabel(String(o), icon, lang),
          })),
          controllable: lightSelect.supported_features.includes("select_option"),
        };
      }
    }

    const lightActions = buildActionTriggers(deviceRecords, icon, lang).filter(
      (a) =>
        !(
          capabilities.power?.controllable &&
          (a.label === "切换开关" || a.label === "电源开关" || a.label === "Toggle" || a.label === "Power")
        ),
    );
    if (lightActions.length > 0) {
      capabilities.actions = lightActions;
    }

    conciseSubtitle = capabilities.power?.isOn
      ? briPct !== undefined
        ? text(lang, `亮度 ${briPct}%`, `Brightness ${briPct}%`)
        : capabilities.modeBar
          ? text(lang, `场景 · ${capabilities.modeBar.currentLabel}`, `Scene · ${capabilities.modeBar.currentLabel}`)
          : text(lang, "照明开启", "Lights on")
      : text(lang, "已关闭", "Off");
  }

  // 4. Climate & Thermostat capability
  if (archetype === "climate") {
    ({ isActive, statusBadge, conciseSubtitle } = applyClimateCapabilities({
      deviceRecords, icon, telemetry, capabilities, isActive, statusBadge, conciseSubtitle, lang,
    }));
  }

  // 5. Cycle / Batch task appliances (Rice cooker, Washer, Dishwasher, Microwave, Vacuum)
  if (archetype === "cycle_appliance") {
    ({ isActive, statusBadge, conciseSubtitle } = applyCycleCapabilities({
      deviceRecords, icon, telemetry, capabilities, isActive, statusBadge, conciseSubtitle, lang,
    }));
  }

  // 6. Vision & Security (Camera, Doorbell, Smart Lock)
  if (archetype === "vision_security") {
    ({ isActive, statusBadge, conciseSubtitle } = applyVisionCapabilities({
      deviceRecords, icon, telemetry, capabilities, isActive, statusBadge, conciseSubtitle,
      online, source, model, rawDeviceName, primary, lang,
    }));
  }

  // 7. Smart plug telemetry subtitle & Media / Pet actions
  if (icon === "plug") {
    const powerMetric = telemetry.find((m) => m.key === "power");
    if (powerMetric && powerMetric.numericValue && powerMetric.numericValue > 0) {
      conciseSubtitle = `${capabilities.power?.isOn ? text(lang, "供电中", "Power on") : text(lang, "待机", "Standby")} · ${powerMetric.value}`;
    } else {
      conciseSubtitle = capabilities.power?.isOn ? text(lang, "供电中", "Power on") : text(lang, "已关闭", "Off");
    }
  } else if (archetype === "media" || icon === "feeder" || icon === "waterer") {
    capabilities.actions = buildActionTriggers(deviceRecords, icon, lang);
    const mediaOrPetSwitches = deviceRecords
      .filter(
        (r) =>
          r.domain === "switch" &&
          r.entity_id !== capabilities.power?.entityId &&
          r.supported_features.includes("turn_on"),
      )
      .slice(0, 6);
    if (mediaOrPetSwitches.length > 0) {
      capabilities.auxiliaryToggles = mediaOrPetSwitches.map((r) => ({
        id: r.entity_id,
        label: translateSwitchLabel(r, lang),
        entityId: r.entity_id,
        domain: "switch",
        isOn: r.snapshot?.state === "on",
        controllable: r.supported_features.includes("turn_on"),
      }));
    }
    if (icon === "feeder") {
      const eaten = telemetry.find((m) => m.key === "pet_eaten");
      statusBadge = online ? text(lang, "正常", "Normal") : text(lang, "离线", "Offline");
      conciseSubtitle = eaten
        ? text(lang, `今日已进食 ${eaten.value}`, `Eaten today ${eaten.value}`)
        : text(lang, "余粮充足 · 自动计划中", "Food ready · Auto schedule");
    } else if (icon === "waterer") {
      const waterCount = telemetry.find((m) => m.key === "water_count");
      statusBadge = online ? text(lang, "正常", "Normal") : text(lang, "离线", "Offline");
      conciseSubtitle = waterCount
        ? text(lang, `今日出水 ${waterCount.value}`, `Water today ${waterCount.value}`)
        : text(lang, "循环过滤正常", "Filter running");
    } else if (archetype === "media") {
      conciseSubtitle = isActive ? text(lang, "正在播放", "Playing") : text(lang, "待机", "Standby");
    }
  } else if (icon === "sensor" || icon === "router") {
    statusBadge = online ? text(lang, "在线", "Online") : text(lang, "离线", "Offline");
    conciseSubtitle =
      telemetry
        .slice(0, 2)
        .map((m) => `${m.label} ${m.value}`)
        .join(" · ") || sourceLabel;
  }

  if (!online) {
    isActive = false;
    statusBadge = lang === "en-US" ? "Offline" : "离线";
  }

  capabilities.controls = buildUnifiedControls(icon, capabilities, deviceRecords, lang);

  const defaultSpan = resolveDefaultTileSpan(archetype, icon);
  const savedLayout = layoutPrefs?.appliances[groupId];
  const span = savedLayout?.span ?? defaultSpan;
  const order = savedLayout?.order ?? getArchetypeDefaultOrder(archetype, icon);

  return {
    homeName: roomInfo.homeName,
    appliance: {
        id: groupId,
      deviceId: first.device_id ?? first.entity_id,
      source,
      sourceLabel,
      name,
      displayName,
      room: roomInfo.room,
      homeName: roomInfo.homeName,
      model: model || undefined,
      archetype,
      icon,
      defaultSpan,
      span,
      order,
      online,
      isActive,
      statusBadge,
      conciseSubtitle,
      capabilities,
      entityIds: deviceRecords.map((r) => r.entity_id),
    },
  };

}
