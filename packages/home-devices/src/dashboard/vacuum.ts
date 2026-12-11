import type {
  ModeBarCapability,
  RawHomeEntityRecord,
  TelemetryMetric,
  VacuumCapability,
  VacuumConsumableMetric,
  VacuumStatusCode,
} from "../types.js";
import { translateOptionLabel } from "./labels.js";
import { entityLabelText, numericState, stringState } from "./state.js";
import { text, type HomeLang } from "./text.js";

/** 扫地机状态与能力构建。 */
export function resolveVacuumStatus(
  records: RawHomeEntityRecord[],
  batteryPercent?: number,
  lang: HomeLang = "zh-CN",
): { statusCode: VacuumStatusCode; statusLabel: string; chargingLabel?: string } {
  const label = (zh: string, en: string) => text(lang, zh, en);
  const vacuumEntity = records.find((r) => r.domain === "vacuum");
  const chargingSensor = records.find(
    (r) => r.domain === "sensor" && /charging[_-\s]*state|充电状态/i.test(entityLabelText(r)),
  );
  const statusSensor = records.find(
    (r) =>
      r.domain === "sensor" &&
      !/waterbox|拖布|水箱|charging|充电|fault|异常/i.test(entityLabelText(r)) &&
      /status_p_2|work[_-\s]*mode|工作状态|设备状态|\bstatus\b/i.test(entityLabelText(r)),
  );

  const rawChargingText = stringState(chargingSensor);
  const chargingText = !rawChargingText
    ? undefined
    : /^not[_-\s]*charging$/i.test(rawChargingText)
      ? label("未充电", "Not charging")
      : /^go[_-\s]*charging$/i.test(rawChargingText)
        ? label("正在回充", "Returning to dock")
        : /^charging$/i.test(rawChargingText)
          ? batteryPercent !== undefined && batteryPercent >= 100
            ? label("已充满", "Fully charged")
            : label("正在充电", "Charging")
          : /^(full|charge[_-\s]*full|charged)$/i.test(rawChargingText)
            ? label("已充满", "Fully charged")
            : translateOptionLabel(rawChargingText, "vacuum", lang);
  const vacuumState = stringState(vacuumEntity)?.toLowerCase() ?? "";
  const rawSensorState = stringState(statusSensor) ?? "";

  const combined = `${vacuumState} ${rawSensorState} ${rawChargingText ?? ""}`.toLowerCase();

  // Check explicit active cleaning / washing / drying / returning states first
  if (/洗拖布|清洗拖布|washing/i.test(combined) || rawSensorState === "9") {
    return { statusCode: "washing", statusLabel: label("清洗拖布中", "Washing mop"), chargingLabel: chargingText };
  }
  if (/烘干|drying/i.test(combined) || rawSensorState === "8") {
    return { statusCode: "drying", statusLabel: label("拖布烘干中", "Drying mop"), chargingLabel: chargingText };
  }
  if (/集尘|dust/i.test(combined) || rawSensorState === "10") {
    return { statusCode: "dust_collecting", statusLabel: label("自动集尘中", "Collecting dust"), chargingLabel: chargingText };
  }
  if (
    vacuumState === "cleaning" ||
    /正在清扫|清扫中|sweeping|cleaning|mopping|拖地中/i.test(rawSensorState) ||
    rawSensorState === "1" ||
    rawSensorState === "7"
  ) {
    return { statusCode: "cleaning", statusLabel: label("清扫中", "Cleaning"), chargingLabel: chargingText };
  }
  if (
    vacuumState === "returning" ||
    /回充|返回基站|go_charging|returning/i.test(combined) ||
    rawSensorState === "5"
  ) {
    return { statusCode: "returning", statusLabel: label("正在回充", "Returning to dock"), chargingLabel: chargingText };
  }
  if (vacuumState === "paused" || /暂停|paused/i.test(rawSensorState) || rawSensorState === "3") {
    return { statusCode: "paused", statusLabel: label("已暂停", "Paused"), chargingLabel: chargingText };
  }
  if (vacuumState === "error" || /故障|错误|error/i.test(rawSensorState) || rawSensorState === "4") {
    return { statusCode: "error", statusLabel: label("故障需处理", "Error"), chargingLabel: chargingText };
  }

  // Docked / Charging / Sleeping / Standby (including MIoT enum codes 6, 11, 12, 13, 14)
  if (/正在充电|^charging$/i.test(rawChargingText ?? "") || rawSensorState === "6") {
    const statusLabel =
      batteryPercent !== undefined && batteryPercent >= 100
        ? label("基站待命", "Docked")
        : label("正在充电", "Charging");
    return {
      statusCode: batteryPercent !== undefined && batteryPercent >= 100 ? "docked" : "charging",
      statusLabel,
      chargingLabel: chargingText ?? label("正在充电", "Charging"),
    };
  }
  if (
    vacuumState === "docked" ||
    rawSensorState === "11" ||
    rawSensorState === "12" ||
    rawSensorState === "13" ||
    rawSensorState === "14" ||
    /充电完成|已回充|休眠|待机|docked|sleeping|standby|idle/i.test(combined)
  ) {
    return {
      statusCode: "docked",
      statusLabel: label("基站待命", "Docked"),
      chargingLabel: chargingText ?? label("已充满", "Fully charged"),
    };
  }

  return {
    statusCode: "idle",
    statusLabel: label("待机就绪", "Ready"),
    chargingLabel: chargingText,
  };
}
export function buildVacuumCapability(
  records: RawHomeEntityRecord[],
  telemetry: TelemetryMetric[],
  lang: HomeLang = "zh-CN",
): VacuumCapability {
  const batteryMetric = telemetry.find((m) => m.key === "battery");
  const batteryPercent = batteryMetric?.numericValue;
  const { statusCode, statusLabel, chargingLabel } = resolveVacuumStatus(records, batteryPercent, lang);

  const areaSensor = records.find(
    (r) => r.domain === "sensor" && /cleaning_area|清扫面积/i.test(entityLabelText(r)) && !/total|累计/i.test(entityLabelText(r)),
  );
  const timeSensor = records.find(
    (r) => r.domain === "sensor" && /cleaning_time|清扫时间|清扫时长/i.test(entityLabelText(r)) && !/total|累计/i.test(entityLabelText(r)),
  );
  const totalCountSensor = records.find(
    (r) => r.domain === "sensor" && /total_clean_count|累计清扫次数|清扫次数/i.test(entityLabelText(r)),
  );
  const totalAreaSensor = records.find(
    (r) => r.domain === "sensor" && /total_clean_area|累计清扫面积/i.test(entityLabelText(r)),
  );
  const totalTimeSensor = records.find(
    (r) => r.domain === "sensor" && /total_clean_time|累计清扫时间|累计清扫时长/i.test(entityLabelText(r)),
  );
  const waterBoxSensor = records.find(
    (r) => (r.domain === "sensor" || r.domain === "binary_sensor") && /waterbox|拖布安装|水箱状态/i.test(entityLabelText(r)),
  );

  const cleaningAreaSqm = areaSensor ? numericState(areaSensor) : undefined;
  const cleaningMinutes = timeSensor ? numericState(timeSensor) : undefined;
  const totalCleanCount = totalCountSensor ? numericState(totalCountSensor) : undefined;
  const totalCleanAreaSqm = totalAreaSensor ? numericState(totalAreaSensor) : undefined;
  const totalCleanHours = totalTimeSensor ? numericState(totalTimeSensor) : undefined;
  const waterBoxRaw = stringState(waterBoxSensor)?.toLowerCase();
  const waterBoxInstalled =
    waterBoxRaw !== undefined ? waterBoxRaw === "yes" || waterBoxRaw === "on" || waterBoxRaw === "true" || waterBoxRaw === "1" : undefined;

  // Mop water output mode bar
  let mopModeBar: ModeBarCapability | undefined;
  const mopSelect = records.find(
    (r) => r.domain === "select" && /mop_mode|water_output|水量|湿度|拖地档位/i.test(entityLabelText(r)),
  );
  if (mopSelect) {
    const rawOpts = Array.isArray(mopSelect.snapshot?.attributes?.options)
      ? (mopSelect.snapshot.attributes.options as string[])
      : [];
    if (rawOpts.length > 0) {
      const cur = stringState(mopSelect) ?? String(rawOpts[0]);
      mopModeBar = {
        entityId: mopSelect.entity_id,
        domain: "select",
        service: "select_option",
        parameterKey: "option",
        currentMode: cur,
        currentLabel: translateOptionLabel(cur, "mop", lang),
        options: rawOpts.slice(0, 5).map((o) => ({ value: String(o), label: translateOptionLabel(String(o), "mop", lang) })),
        controllable: mopSelect.supported_features.includes("select_option"),
      };
    }
  }

  // Consumables (Main brush, Side brush, Filter, Mop pad)
  const consumables: VacuumConsumableMetric[] = [];
  const addConsumable = (
    id: string,
    label: string,
    levelRegex: RegExp,
    hoursRegex: RegExp,
  ) => {
    const levelRec = records.find((r) => r.domain === "sensor" && levelRegex.test(entityLabelText(r)));
    if (!levelRec) return;
    const pct = numericState(levelRec);
    if (pct === undefined) return;
    const hoursRec = records.find((r) => r.domain === "sensor" && hoursRegex.test(entityLabelText(r)));
    const hours = hoursRec ? numericState(hoursRec) : undefined;
    consumables.push({
      id,
      label,
      percent: Math.max(0, Math.min(100, Math.round(pct))),
      ...(hours !== undefined ? { remainingHours: Math.max(0, Math.round(hours)) } : {}),
    });
  };

  addConsumable(
    "main_brush",
    text(lang, "主刷寿命", "Main brush"),
    /主刷.*寿命百分比|brush_life_level_p_14_1|main cleaning brush.*brush life level|_s9_p2_brush_life_level|main_brush_life/i,
    /主刷.*剩余寿命|brush_left_time_p_14_2|main cleaning brush.*brush left time|_s9_p1_brush_left_time/i,
  );
  addConsumable(
    "side_brush",
    text(lang, "边刷寿命", "Side brush"),
    /边刷.*寿命百分比|brush_life_level_p_15_1|side cleaning brush.*brush life level|_s10_p2_brush_life_level|side_brush_life/i,
    /边刷.*剩余寿命|brush_left_time_p_15_2|side cleaning brush.*brush left time|_s10_p1_brush_left_time/i,
  );
  addConsumable(
    "filter",
    text(lang, "滤芯寿命", "Filter"),
    /滤芯.*寿命百分比|filter_life_level_p_13_1|_s11_p1_filter_life_level|filter_life/i,
    /滤芯.*剩余寿命|filter_left_time_p_13_2|_s11_p2_filter_left_time/i,
  );
  addConsumable(
    "mop",
    text(lang, "拖布寿命", "Mop pad"),
    /拖布.*寿命百分比|brush_life_level_p_16_1|_s18_p1_mop_life_level|mop_life/i,
    /拖布.*剩余寿命|brush_left_time_p_16_2|_s18_p2_mop_left_time/i,
  );

  return {
    statusCode,
    statusLabel,
    chargingLabel,
    batteryPercent,
    cleaningAreaSqm,
    cleaningMinutes,
    totalCleanCount,
    totalCleanAreaSqm,
    totalCleanHours,
    waterBoxInstalled,
    mopModeBar,
    consumables,
  };
}
