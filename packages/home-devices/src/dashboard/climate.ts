import type {
  ApplianceCapabilities,
  ApplianceIconKind,
  ModeOption,
  RawHomeEntityRecord,
  TelemetryMetric,
} from "../types.js";
import { buildActionTriggers } from "./appliance.js";
import { translateOptionLabel, translateSwitchLabel } from "./labels.js";
import { entityLabelText, normalizeCelsius, numericState, stringState } from "./state.js";
import { text, type HomeLang } from "./text.js";

export interface ClimateStatus {
  isActive: boolean;
  statusBadge: string;
  conciseSubtitle: string;
}

/** Applies the climate/thermostat/AC/fan/purifier capability branch in place. */
export function applyClimateCapabilities(input: {
  deviceRecords: RawHomeEntityRecord[];
  icon: ApplianceIconKind;
  telemetry: TelemetryMetric[];
  capabilities: ApplianceCapabilities;
  isActive: boolean;
  statusBadge: string;
  conciseSubtitle: string;
  lang: HomeLang;
}): ClimateStatus {
  const { deviceRecords, icon, telemetry, capabilities, lang } = input;
  let { isActive, statusBadge, conciseSubtitle } = input;

  const climateRec = deviceRecords.find((r) => r.domain === "climate" || r.domain === "humidifier");
  const fanEntity = deviceRecords.find((r) => r.domain === "fan");
  const targetNumRec =
    (icon === "kettle"
      ? deviceRecords.find(
          (r) => r.domain === "number" && /保温温度|keep.warm.temperature|keep_warm_temp/i.test(entityLabelText(r)),
        )
      : undefined) ??
    deviceRecords.find(
      (r) => r.domain === "number" && /目标温度|保温温度|设定温度|target_temp|keep_warm_temp/i.test(entityLabelText(r)),
    );
  const currentTempMetric = telemetry.find((m) => m.key === "temperature");
  const unitAttr = String(climateRec?.snapshot?.attributes?.unit_of_measurement ?? "");
  const rawCurrentAttr =
    typeof climateRec?.snapshot?.attributes?.current_temperature === "number"
      ? (climateRec.snapshot.attributes.current_temperature as number)
      : undefined;
  const normalizedCurrentAttr =
    rawCurrentAttr !== undefined ? normalizeCelsius(rawCurrentAttr, unitAttr, true) : undefined;
  // Ignore invalid >45°C outdoor pipe readings when AC is off
  const attrCurrentTemp =
    normalizedCurrentAttr !== undefined && normalizedCurrentAttr <= 45
      ? normalizedCurrentAttr
      : currentTempMetric?.numericValue;

  if (climateRec && climateRec.domain === "climate") {
    const rawTarget =
      typeof climateRec.snapshot?.attributes?.temperature === "number"
        ? (climateRec.snapshot.attributes.temperature as number)
        : 26;
    const target = normalizeCelsius(rawTarget, unitAttr, true);
    const rawMin =
      typeof climateRec.snapshot?.attributes?.min_temp === "number"
        ? (climateRec.snapshot.attributes.min_temp as number)
        : 16;
    const minTemp = rawMin > 45 ? 16 : rawMin;
    const rawMax =
      typeof climateRec.snapshot?.attributes?.max_temp === "number"
        ? (climateRec.snapshot.attributes.max_temp as number)
        : 31;
    const maxTemp = rawMax > 50 ? 31 : rawMax;
    const step =
      typeof climateRec.snapshot?.attributes?.target_temp_step === "number"
        ? (climateRec.snapshot.attributes.target_temp_step as number)
        : 0.5;
    capabilities.thermostat = {
      entityId: climateRec.entity_id,
      domain: "climate",
      currentTemp: attrCurrentTemp,
      targetTemp: target,
      minTemp,
      maxTemp,
      step,
      unit: "°C",
      controllable:
        climateRec.supported_features.includes("set_temperature") ||
        climateRec.supported_features.includes("turn_on"),
    };

    const rawModes = Array.isArray(climateRec.snapshot?.attributes?.hvac_modes)
      ? (climateRec.snapshot?.attributes?.hvac_modes as string[])
      : ["cool", "heat", "dry", "auto", "off"];
    const options: ModeOption[] = rawModes.map((m) => ({
      value: String(m),
      label: translateOptionLabel(String(m), "ac", lang),
    }));
    const currentMode = String(climateRec.snapshot?.state ?? "cool");
    capabilities.modeBar = {
      entityId: climateRec.entity_id,
      domain: "climate",
      service: "set_hvac_mode",
      parameterKey: "hvac_mode",
      currentMode,
      currentLabel: translateOptionLabel(currentMode, "ac", lang),
      options,
      controllable:
        climateRec.supported_features.includes("set_hvac_mode") ||
        climateRec.supported_features.includes("turn_on"),
    };

    if (Array.isArray(climateRec.snapshot?.attributes?.fan_modes)) {
      const rawFanModes = climateRec.snapshot.attributes.fan_modes as string[];
      if (rawFanModes.length > 0) {
        const curFan = String(climateRec.snapshot?.attributes?.fan_mode ?? rawFanModes[0]);
        capabilities.fanLevel = {
          entityId: climateRec.entity_id,
          domain: "climate",
          service: "set_fan_mode",
          parameterKey: "fan_mode",
          currentMode: curFan,
          currentLabel: translateOptionLabel(curFan, "fan", lang),
          options: rawFanModes.slice(0, 8).map((fm) => ({
            value: String(fm),
            label: translateOptionLabel(String(fm), "fan", lang),
          })),
          controllable:
            climateRec.supported_features.includes("set_fan_mode") ||
            climateRec.supported_features.includes("turn_on"),
        };
      }
    }

    isActive = currentMode !== "off" && currentMode !== "unavailable" && currentMode !== "unknown";
    const modeTitle = translateOptionLabel(currentMode, "ac", lang) || text(lang, "运行中", "Running");
    statusBadge = isActive ? modeTitle : text(lang, "已关闭", "Off");
    conciseSubtitle = isActive
      ? `${modeTitle} · ${target}°C`
      : attrCurrentTemp !== undefined
        ? text(lang, `已关闭 · 室温 ${attrCurrentTemp}°C`, `Off · Room ${attrCurrentTemp}°C`)
        : text(lang, `已关闭 · 设定 ${target}°C`, `Off · Set ${target}°C`);
  } else if (targetNumRec) {
    const target = numericState(targetNumRec) ?? (icon === "kettle" ? 55 : 26);
    const minTemp =
      typeof targetNumRec.snapshot?.attributes?.min === "number"
        ? (targetNumRec.snapshot.attributes.min as number)
        : icon === "kettle"
          ? 40
          : 16;
    const maxTemp =
      typeof targetNumRec.snapshot?.attributes?.max === "number"
        ? (targetNumRec.snapshot.attributes.max as number)
        : icon === "kettle"
          ? 90
          : 45;
    const step =
      typeof targetNumRec.snapshot?.attributes?.step === "number"
        ? (targetNumRec.snapshot.attributes.step as number)
        : icon === "kettle"
          ? 1
          : 0.5;
    capabilities.thermostat = {
      entityId: targetNumRec.entity_id,
      domain: "number",
      currentTemp: attrCurrentTemp,
      targetTemp: target,
      minTemp,
      maxTemp,
      step,
      unit: "°C",
      controllable: targetNumRec.supported_features.includes("set_value"),
    };
    if (icon === "kettle") {
      const kettleStatusRec = deviceRecords.find(
        (r) => r.domain === "sensor" && /\bstatus\b|状态/i.test(entityLabelText(r)),
      );
      const rawKettleSt = (stringState(kettleStatusRec) ?? "").trim();
      const kettleStage =
        /heating|boil|加热|煮沸/i.test(rawKettleSt)
          ? "heating"
          : /dechlorin|除氯/i.test(rawKettleSt)
            ? "dechlorinating"
            : /cool|降温|速冷/i.test(rawKettleSt)
              ? "cooling"
              : /keep.?warm|保温/i.test(rawKettleSt)
                ? "keep_warm"
                : /power.?off|关机/i.test(rawKettleSt)
                  ? "off"
                  : /idle|standby|off|^0$|待机|休眠/i.test(rawKettleSt)
                    ? "standby"
                    : rawKettleSt
                      ? "other"
                      : "standby";
      const kettleStageLabel =
        kettleStage === "heating"
          ? text(lang, "加热中", "Heating")
          : kettleStage === "dechlorinating"
            ? text(lang, "除氯中", "Descaling")
            : kettleStage === "cooling"
              ? text(lang, "降温中", "Cooling")
              : kettleStage === "keep_warm"
                ? text(lang, "保温中", "Keep warm")
                : kettleStage === "off"
                  ? text(lang, "已关机", "Off")
                  : kettleStage === "other"
                    ? translateOptionLabel(rawKettleSt, "kettle", lang)
                    : text(lang, "待机", "Standby");
      const kettleRunning = kettleStage !== "standby" && kettleStage !== "off";
      isActive = kettleRunning;
      statusBadge = kettleStageLabel;
      conciseSubtitle = [
        kettleStageLabel,
        attrCurrentTemp !== undefined
          ? text(lang, `水温 ${attrCurrentTemp}°C`, `Water ${attrCurrentTemp}°C`)
          : undefined,
        text(lang, `保温 ${target}°C`, `Keep warm ${target}°C`),
      ]
        .filter(Boolean)
        .join(" · ");
    } else {
      isActive = capabilities.power ? capabilities.power.isOn : true;
      statusBadge = isActive
        ? `${target}°C`
        : text(lang, "已关闭", "Off");
      conciseSubtitle = isActive
        ? text(
            lang,
            `设定 ${target}°C${attrCurrentTemp !== undefined ? ` · 室温 ${attrCurrentTemp}°C` : ""}`,
            `Set ${target}°C${attrCurrentTemp !== undefined ? ` · Room ${attrCurrentTemp}°C` : ""}`,
          )
        : attrCurrentTemp !== undefined
          ? text(lang, `室温 ${attrCurrentTemp}°C`, `Room ${attrCurrentTemp}°C`)
          : text(lang, `设定 ${target}°C`, `Set ${target}°C`);
    }
  } else {
    const tempStr = currentTempMetric ? currentTempMetric.value : undefined;
    const pmMetric = telemetry.find((m) => m.key === "pm25");
    const pmStr = pmMetric ? `PM2.5 ${pmMetric.value}${pmMetric.badge ? ` ${pmMetric.badge}` : ""}` : undefined;
    conciseSubtitle = [tempStr, pmStr].filter(Boolean).join(" · ") || statusBadge;
  }

  // Mode bar for fan / purifier / dehumidifier / Direct MIoT AC / kettle
  if (!capabilities.modeBar) {
    if (
      fanEntity &&
      icon !== "kettle" &&
      Array.isArray(fanEntity.snapshot?.attributes?.preset_modes) &&
      (fanEntity.snapshot.attributes.preset_modes as string[]).length > 0
    ) {
      const rawOpts = fanEntity.snapshot.attributes.preset_modes as string[];
      const current = String(
        fanEntity.snapshot?.attributes?.preset_mode ?? rawOpts[0] ?? text(lang, "直吹风", "Direct airflow"),
      );
      capabilities.modeBar = {
        entityId: fanEntity.entity_id,
        domain: "fan",
        service: "set_preset_mode",
        parameterKey: "preset_mode",
        currentMode: current,
        currentLabel: translateOptionLabel(current, icon, lang),
        options: rawOpts.slice(0, 6).map((o) => ({
          value: String(o),
          label: translateOptionLabel(String(o), icon, lang),
        })),
        controllable:
          fanEntity.supported_features.includes("set_preset_mode") ||
          fanEntity.supported_features.includes("turn_on"),
      };
    } else {
      const modeSelectRec =
        deviceRecords.find(
          (r) =>
            r.domain === "select" &&
            !/fan_level|风速|档位|angle|角度|led|light|lock|童锁|screen|息屏|out[_-\s]*water|出水|indicator|指示灯/i.test(
              entityLabelText(r),
            ) &&
            /\bmode\b|模式|功能|水温|water/i.test(entityLabelText(r)),
        ) ??
        deviceRecords.find(
          (r) =>
            r.domain === "select" &&
            !/angle|角度|led|light|lock|童锁|screen|息屏|out[_-\s]*water|出水|indicator|指示灯/i.test(
              entityLabelText(r),
            ) &&
            /模式|档位|mode|fan_level/i.test(entityLabelText(r)),
        );
      if (modeSelectRec) {
        const rawOpts = Array.isArray(modeSelectRec.snapshot?.attributes?.options)
          ? (modeSelectRec.snapshot.attributes.options as string[])
          : [];
        if (rawOpts.length > 0) {
          const current = stringState(modeSelectRec) ?? String(rawOpts[0]);
          capabilities.modeBar = {
            entityId: modeSelectRec.entity_id,
            domain: "select",
            service: "select_option",
            parameterKey: "option",
            currentMode: current,
            currentLabel: translateOptionLabel(current, icon, lang),
            options: rawOpts.map((o) => ({
              value: String(o),
              label: translateOptionLabel(String(o), icon, lang),
            })),
            controllable: modeSelectRec.supported_features.includes("select_option"),
          };
        }
      }
    }
  }

  // Fan level bar for fan / AC / purifier
  if (!capabilities.fanLevel) {
    const fanLevelSelect = deviceRecords.find(
      (r) =>
        r.domain === "select" &&
        r.entity_id !== capabilities.modeBar?.entityId &&
        /fan_level|风速|档位/i.test(entityLabelText(r)),
    );
    if (fanLevelSelect) {
      const rawOpts = Array.isArray(fanLevelSelect.snapshot?.attributes?.options)
        ? (fanLevelSelect.snapshot.attributes.options as string[])
        : [];
      if (rawOpts.length > 0) {
        const current = stringState(fanLevelSelect) ?? String(rawOpts[0]);
        capabilities.fanLevel = {
          entityId: fanLevelSelect.entity_id,
          domain: "select",
          service: "select_option",
          parameterKey: "option",
          currentMode: current,
          currentLabel: translateOptionLabel(current, "fan", lang),
          options: rawOpts.slice(0, 8).map((o) => ({
            value: String(o),
            label: translateOptionLabel(String(o), "fan", lang),
          })),
          controllable: fanLevelSelect.supported_features.includes("select_option"),
        };
      }
    } else if (fanEntity && fanEntity.supported_features.includes("set_percentage")) {
      const pct =
        typeof fanEntity.snapshot?.attributes?.percentage === "number"
          ? (fanEntity.snapshot.attributes.percentage as number)
          : 25;
      const quantized = pct <= 25 ? "25" : pct <= 50 ? "50" : pct <= 75 ? "75" : "100";
      const levelLabel = (level: number) =>
        lang === "en-US" ? `Level ${level}` : `${level}档`;
      const levelMap: Record<string, string> = {
        "25": levelLabel(1),
        "50": levelLabel(2),
        "75": levelLabel(3),
        "100": levelLabel(4),
      };
      capabilities.fanLevel = {
        entityId: fanEntity.entity_id,
        domain: "fan",
        service: "set_percentage",
        parameterKey: "percentage",
        currentMode: quantized,
        currentLabel: levelMap[quantized] ?? `${pct}%`,
        options: [
          { value: "25", label: levelLabel(1) },
          { value: "50", label: levelLabel(2) },
          { value: "75", label: levelLabel(3) },
          { value: "100", label: levelLabel(4) },
        ],
        controllable: true,
      };
    }
  }

  if (icon === "ac" && capabilities.thermostat) {
    const modeLabel = capabilities.modeBar?.currentLabel ?? text(lang, "运行中", "Running");
    if (isActive) {
      statusBadge = `${modeLabel} ${capabilities.thermostat.targetTemp}°C`;
      conciseSubtitle = `${modeLabel} · ${capabilities.thermostat.targetTemp}°C`;
    } else {
      statusBadge = text(lang, "已关闭", "Off");
    }
  } else if (icon === "fan") {
    const modeLabel = capabilities.modeBar?.currentLabel;
    const levelLabel = capabilities.fanLevel?.currentLabel;
    if (isActive) {
      statusBadge = levelLabel ?? modeLabel ?? text(lang, "送风中", "Blowing");
      conciseSubtitle =
        [modeLabel, levelLabel].filter(Boolean).join(" · ") || text(lang, "运行中", "Running");
    } else {
      statusBadge = text(lang, "已关闭", "Off");
      conciseSubtitle = levelLabel
        ? text(lang, `已关闭 · 记忆${levelLabel}`, `Off · Last ${levelLabel}`)
        : modeLabel
          ? text(lang, `已关闭 · ${modeLabel}`, `Off · ${modeLabel}`)
          : text(lang, "待机", "Standby");
    }
  } else if (icon === "purifier") {
    const pmMetric = telemetry.find((m) => m.key === "pm25");
    const modeLabel = capabilities.modeBar?.currentLabel;
    statusBadge = isActive ? modeLabel ?? text(lang, "净化中", "Purifying") : text(lang, "已关闭", "Off");
    conciseSubtitle =
      [
        pmMetric ? `PM2.5 ${pmMetric.value}${pmMetric.badge ? ` ${pmMetric.badge}` : ""}` : undefined,
        modeLabel,
      ]
        .filter(Boolean)
        .join(" · ") || statusBadge;
  }

  capabilities.actions = buildActionTriggers(deviceRecords, icon, lang);

  const auxSwitches = deviceRecords
    .filter(
      (r) =>
        r.domain === "switch" &&
        r.entity_id !== capabilities.power?.entityId &&
        r.supported_features.includes("turn_on") &&
        /扫风|摇头|摆风|直吹|辅热|睡眠|干燥|负离子|保温|除菌|除氯|速冷|煮沸|节能|指示灯|童锁|提示音|swing|straight[_-\s]*blowing|heater|sleep|dryer|anion|keep[_-\s]*warm|dechlorination|rapid[_-\s]*cooling|over[_-\s]*boiling|eco|indicator|physical[_-\s]*controls[_-\s]*locked|child[_-\s]*lock|alarm/i.test(
          entityLabelText(r),
        ),
    )
    .slice(0, 8);
  if (auxSwitches.length > 0) {
    capabilities.auxiliaryToggles = auxSwitches.map((r) => ({
      id: r.entity_id,
      label: translateSwitchLabel(r, lang),
      entityId: r.entity_id,
      domain: "switch",
      isOn: r.snapshot?.state === "on",
      controllable: r.supported_features.includes("turn_on"),
    }));
  }
  return { isActive, statusBadge, conciseSubtitle };
}
