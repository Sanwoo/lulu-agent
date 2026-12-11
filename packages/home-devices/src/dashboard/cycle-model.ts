import type {
  ApplianceCapabilities,
  ApplianceIconKind,
  RawHomeEntityRecord,
  TelemetryMetric,
} from "../types.js";
import { buildActionTriggers } from "./appliance.js";
import { buildCycleTaskCapability } from "./cycle.js";
import { translateOptionLabel, translateSwitchLabel } from "./labels.js";
import { entityLabelText, stringState } from "./state.js";
import { text, type HomeLang } from "./text.js";
import { buildVacuumCapability } from "./vacuum.js";

export interface CycleStatus {
  isActive: boolean;
  statusBadge: string;
  conciseSubtitle: string;
}

/** Applies the cycle / batch / vacuum capability branch in place. */
export function applyCycleCapabilities(input: {
  deviceRecords: RawHomeEntityRecord[];
  icon: ApplianceIconKind;
  telemetry: TelemetryMetric[];
  capabilities: ApplianceCapabilities;
  isActive: boolean;
  statusBadge: string;
  conciseSubtitle: string;
  lang: HomeLang;
}): CycleStatus {
  const { deviceRecords, icon, telemetry, capabilities, lang } = input;
  let { isActive, statusBadge, conciseSubtitle } = input;

  const vacuumCap = icon === "vacuum" ? buildVacuumCapability(deviceRecords, telemetry, lang) : undefined;
  if (vacuumCap) {
    capabilities.vacuum = vacuumCap;
  }

  const cycle = buildCycleTaskCapability(icon, deviceRecords, telemetry, vacuumCap, lang);
  capabilities.cycleTask = cycle;
  capabilities.actions = buildActionTriggers(deviceRecords, icon, lang);

  const modeSelect = deviceRecords.find(
    (r) =>
      r.domain === "select" &&
      !/mop_mode|water_output|水量/i.test(entityLabelText(r)) &&
      /模式|程序|菜单|吸力|mode/i.test(entityLabelText(r)),
  );
  if (modeSelect) {
    const rawOpts = Array.isArray(modeSelect.snapshot?.attributes?.options)
      ? (modeSelect.snapshot.attributes.options as string[])
      : [];
    if (rawOpts.length > 0) {
      const cur = stringState(modeSelect) ?? String(rawOpts[0]);
      const translatedCur = translateOptionLabel(cur, icon, lang);
      capabilities.modeBar = {
        entityId: modeSelect.entity_id,
        domain: "select",
        service: "select_option",
        parameterKey: "option",
        currentMode: cur,
        currentLabel: translatedCur,
        options: rawOpts.map((o) => ({
          value: String(o),
          label: translateOptionLabel(String(o), icon, lang),
        })),
        controllable: modeSelect.supported_features.includes("select_option"),
      };
      cycle.recipeLabel = translatedCur;
    }
  }

  // Auxiliary toggles for cycle appliances (e.g. rice cooker auto-keep-warm, vacuum carpet boost, washer sterilization, child lock, alarm)
  const cycleAuxSwitches = deviceRecords
    .filter(
      (r) =>
        r.domain === "switch" &&
        r.entity_id !== capabilities.power?.entityId &&
        r.supported_features.includes("turn_on") &&
        /保温|地毯|除菌|烘干|抖散|童锁|提示音|高水位|智洗|灵云|keep[_-\s]*warm|carpet|steril|dry|high[_-\s]*water[_-\s]*switch|one[_-\s]*click[_-\s]*wash|ai[_-\s]*mode|physical[_-\s]*controls[_-\s]*locked|child[_-\s]*lock|alarm/i.test(
          entityLabelText(r),
        ),
    )
    .slice(0, 8);
  if (cycleAuxSwitches.length > 0) {
    capabilities.auxiliaryToggles = cycleAuxSwitches.map((r) => ({
      id: r.entity_id,
      label: translateSwitchLabel(r, lang),
      entityId: r.entity_id,
      domain: "switch",
      isOn: r.snapshot?.state === "on",
      controllable: r.supported_features.includes("turn_on"),
    }));
  }

  if (icon === "vacuum" && vacuumCap) {
    isActive = cycle.isRunning;
    statusBadge = vacuumCap.statusLabel;
    const parts: string[] = [];
    if (vacuumCap.batteryPercent !== undefined) {
      parts.push(text(lang, `电量 ${vacuumCap.batteryPercent}%`, `Battery ${vacuumCap.batteryPercent}%`));
    }
    if (vacuumCap.cleaningAreaSqm !== undefined && vacuumCap.cleaningAreaSqm > 0) {
      parts.push(
        cycle.isRunning
          ? text(lang, `已扫 ${vacuumCap.cleaningAreaSqm}㎡`, `Cleaned ${vacuumCap.cleaningAreaSqm}㎡`)
          : text(lang, `上次 ${vacuumCap.cleaningAreaSqm}㎡`, `Last ${vacuumCap.cleaningAreaSqm}㎡`),
      );
    } else if (vacuumCap.chargingLabel) {
      parts.push(vacuumCap.chargingLabel);
    }
    conciseSubtitle = parts.join(" · ") || vacuumCap.statusLabel;
  } else {
    isActive = cycle.isRunning;
    statusBadge = cycle.stageLabel;
    const distinctRecipe =
      cycle.recipeLabel &&
      !cycle.stageLabel.includes(cycle.recipeLabel) &&
      !cycle.recipeLabel.includes(cycle.stageLabel)
        ? cycle.recipeLabel
        : undefined;
    if (cycle.remainingMinutes !== undefined && cycle.remainingMinutes > 0) {
      conciseSubtitle = distinctRecipe
        ? text(lang, `${distinctRecipe} · 剩余 ${cycle.remainingMinutes}m`, `${distinctRecipe} · ${cycle.remainingMinutes}m left`)
        : text(lang, `剩余 ${cycle.remainingMinutes}m`, `${cycle.remainingMinutes}m left`);
    } else if (cycle.keepWarmMinutes !== undefined && cycle.keepWarmMinutes > 0) {
      conciseSubtitle = text(lang, `已保温 ${cycle.keepWarmMinutes}m`, `Kept warm ${cycle.keepWarmMinutes}m`);
    } else if (cycle.temperatureCelsius !== undefined) {
      conciseSubtitle = `${cycle.temperatureCelsius}°C · ${cycle.stageLabel}`;
    } else if (distinctRecipe) {
      conciseSubtitle = `${distinctRecipe} · ${cycle.stageLabel}`;
    } else {
      conciseSubtitle = cycle.stageLabel;
    }
  }
  return { isActive, statusBadge, conciseSubtitle };
}
