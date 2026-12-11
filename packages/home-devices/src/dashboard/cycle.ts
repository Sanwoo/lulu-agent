import type {
  ApplianceIconKind,
  CycleTaskCapability,
  RawHomeEntityRecord,
  TelemetryMetric,
  VacuumCapability,
} from "../types.js";
import { entityLabelText, numericState, stringState } from "./state.js";
import { text, type HomeLang } from "./text.js";

const EN_CYCLE_STAGE_LABELS: Record<string, string> = {
  待机: "Standby",
  精煮中: "Cooking",
  烹饪中: "Cooking",
  洗涤中: "Washing",
  运行中: "Running",
  保温中: "Keep warm",
  已暂停: "Paused",
  已完成: "Done",
  保管中: "Keep fresh",
  烘干中: "Drying",
  预洗中: "Pre-rinsing",
  主洗中: "Main wash",
  漂洗中: "Rinsing",
  预热中: "Preheating",
  吸水中: "Soaking",
  沸腾中: "Boiling",
  焖饭中: "Resting",
  加热中: "Heating",
  烘烤中: "Baking",
  散温中: "Cooling",
  称重中: "Weighing",
  脱水中: "Spinning",
  抖散中: "Shaking",
};
const EN_STAGE_NAMES: Record<string, string> = {
  预热: "Preheating",
  吸水: "Soaking",
  沸腾: "Boiling",
  焖饭: "Resting",
  保温: "Keep warm",
  加热: "Heating",
  烘烤: "Baking",
  散温: "Cooling",
  称重: "Weighing",
  洗涤: "Washing",
  漂洗: "Rinsing",
  脱水: "Spinning",
  抖散: "Shaking",
  预洗: "Pre-rinse",
  主洗: "Main wash",
  烘干: "Drying",
  保管: "Keep fresh",
  清扫: "Cleaning",
  回充: "Returning",
  集尘: "Dust collection",
  洗拖布: "Washing mop",
  运行: "Running",
};

/** 洗衣/洗碗等周期任务文本与能力构建。 */
export function normalizeCycleStageText(
  rawStage: string,
  icon: ApplianceIconKind,
  lang: HomeLang = "zh-CN",
): string {
  const zh = normalizeCycleStageTextZh(rawStage, icon);
  return lang === "en-US" ? EN_CYCLE_STAGE_LABELS[zh] ?? zh : zh;
}
function normalizeCycleStageTextZh(rawStage: string, icon: ApplianceIconKind): string {
  const trimmed = rawStage.trim();
  const lower = trimmed.toLowerCase();
  if (
    !trimmed ||
    lower === "off" ||
    lower === "idle" ||
    lower === "standby" ||
    lower === "no" ||
    lower === "false" ||
    lower === "devicesleep" ||
    lower === "sleep"
  ) {
    return "待机";
  }
  if (lower === "yes" || lower === "true") {
    return "待机";
  }
  // Translate raw MIoT numeric status codes if any leaked through
  if (/^\d+$/.test(trimmed)) {
    const code = Number(trimmed);
    if (code === 0 || code === 1) return "待机";
    if (code === 2) return icon === "cooker" ? "精煮中" : icon === "washer" || icon === "dishwasher" ? "洗涤中" : "运行中";
    if (code === 3) return icon === "cooker" ? "保温中" : "已暂停";
    if (code === 4) return "已完成";
    return "待机";
  }
  if (lower === "busy" || lower === "running") {
    return icon === "cooker" ? "烹饪中" : icon === "washer" || icon === "dishwasher" ? "洗涤中" : "运行中";
  }
  if (lower === "paused" || lower === "pause") {
    return "已暂停";
  }
  if (lower === "completed" || lower === "finish" || lower === "finished") {
    return "已完成";
  }
  if (lower === "preservation") {
    return "保管中";
  }
  if (lower === "drying") {
    return "烘干中";
  }
  if (lower === "pre-wash") {
    return "预洗中";
  }
  if (lower === "main-wash") {
    return "主洗中";
  }
  if (lower === "rinse") {
    return "漂洗中";
  }
  if (lower === "on" || lower === "cooking") {
    return icon === "cooker" ? "精煮中" : "运行中";
  }
  if (lower === "keep_warm" || lower === "keep warm" || /保温/.test(trimmed)) {
    return "保温中";
  }
  if (/^(预热|吸水|沸腾|焖饭|加热|烘烤|散温|称重|洗涤|预洗|主洗|漂洗|脱水|抖散|烘干|保管)$/.test(trimmed)) {
    return `${trimmed}中`;
  }
  return trimmed;
}
export function buildCycleTaskCapability(
  icon: ApplianceIconKind,
  records: RawHomeEntityRecord[],
  telemetry: TelemetryMetric[],
  vacuumCap?: VacuumCapability,
  lang: HomeLang = "zh-CN",
): CycleTaskCapability {
  const defaultStages: Record<string, string[]> = {
    cooker: ["预热", "吸水", "沸腾", "焖饭", "保温"],
    microwave: ["预热", "加热", "烘烤", "散温"],
    washer: ["称重", "洗涤", "漂洗", "脱水", "抖散"],
    dishwasher: ["预洗", "主洗", "漂洗", "烘干", "保管"],
    vacuum: ["清扫", "回充", "集尘", "洗拖布", "烘干"],
  };
  const stages = (defaultStages[icon] ?? ["预热", "运行", "散温"]).map((stage) =>
    lang === "en-US" ? EN_STAGE_NAMES[stage] ?? stage : stage,
  );

  if (icon === "vacuum" && vacuumCap) {
    const isRunning =
      vacuumCap.statusCode === "cleaning" ||
      vacuumCap.statusCode === "returning" ||
      vacuumCap.statusCode === "washing" ||
      vacuumCap.statusCode === "drying" ||
      vacuumCap.statusCode === "dust_collecting";
    const activeStageIndex =
      vacuumCap.statusCode === "cleaning"
        ? 0
        : vacuumCap.statusCode === "returning"
          ? 1
          : vacuumCap.statusCode === "dust_collecting"
            ? 2
            : vacuumCap.statusCode === "washing"
              ? 3
              : vacuumCap.statusCode === "drying"
                ? 4
                : -1;
    return {
      stageLabel: vacuumCap.statusLabel,
      stages,
      activeStageIndex,
      remainingMinutes: vacuumCap.cleaningMinutes,
      progressPercent: isRunning ? 65 : 0,
      isRunning,
      subStatus:
        vacuumCap.batteryPercent !== undefined
          ? text(lang, `电量 ${vacuumCap.batteryPercent}%`, `Battery ${vacuumCap.batteryPercent}%`)
          : vacuumCap.chargingLabel,
    };
  }

  const statusSensor = records.find(
    (r) =>
      r.domain === "sensor" &&
      !/waterbox|拖布|水箱|fault|异常|预约|keep_warm|保温/i.test(entityLabelText(r)) &&
      /设备状态|工作状态|阶段|status_p_2|stage|\bstatus\b/i.test(entityLabelText(r)),
  );
  const remainingSensor =
    records.find(
      (r) =>
        (r.domain === "sensor" || r.domain === "number") &&
        !/预约|pre_left|keep_warm|保温|滤芯|刷|filter|brush/i.test(entityLabelText(r)) &&
        /剩余时间|剩余时长|left_time|remaining/i.test(entityLabelText(r)),
    ) ??
    records.find(
      (r) =>
        (r.domain === "sensor" || r.domain === "number") &&
        !/滤芯|刷|filter|brush/i.test(entityLabelText(r)) &&
        /剩余时间|剩余时长|left_time|remaining/i.test(entityLabelText(r)),
    );

  const keepWarmSensor = records.find(
    (r) => r.domain === "sensor" && /已保温|保温时间|keep_warm_time/i.test(entityLabelText(r)),
  );
  const targetTempRec = records.find(
    (r) =>
      (r.domain === "number" || r.domain === "sensor") &&
      /目标温度|保温温度|设定温度|target_temperature/i.test(entityLabelText(r)),
  );

  const rawStage = stringState(statusSensor ?? records[0]) ?? "待机";
  const stageLabel = normalizeCycleStageText(rawStage, icon, lang);
  const remainingMinutes = remainingSensor ? numericState(remainingSensor) : undefined;
  const keepWarmMinutes = keepWarmSensor ? numericState(keepWarmSensor) : undefined;
  const targetTempCelsius = targetTempRec ? numericState(targetTempRec) : undefined;
  const tempMetric = telemetry.find((m) => m.key === "temperature");

  const isRunning =
    (remainingMinutes !== undefined && remainingMinutes > 0) ||
    /煮|热|沸|焖|洗|漂|脱|烘|清扫|工作|运行|cooking|washing|cleaning|drying|boiling/i.test(stageLabel) ||
    (lang === "en-US" &&
      /preheating|soaking|baking|rinsing|spinning|weighing|heating|shaking/i.test(stageLabel));

  let activeStageIndex = -1;
  for (let i = 0; i < stages.length; i++) {
    if (stageLabel.includes(stages[i]!)) {
      activeStageIndex = i;
      break;
    }
  }
  if (activeStageIndex < 0 && isRunning && stages.length >= 2) {
    activeStageIndex = icon === "cooker" ? Math.min(2, stages.length - 1) : 1;
  }

  // 没有总时长时只能粗略反推进度并限制在 12%..92%，避免设备仍在运行却显示已完成。
  const progressPercent = isRunning
    ? remainingMinutes !== undefined
      ? Math.max(12, Math.min(92, Math.round(100 - (remainingMinutes / 60) * 100)))
      : undefined
    : stageLabel === "保温中" || stageLabel === "保管中" || stageLabel === "Keep warm" || stageLabel === "Keep fresh"
      ? 100
      : undefined;

  return {
    stageLabel,
    stages,
    activeStageIndex,
    remainingMinutes,
    keepWarmMinutes: keepWarmMinutes !== undefined && keepWarmMinutes > 0 ? keepWarmMinutes : undefined,
    progressPercent,
    temperatureCelsius: tempMetric?.numericValue,
    targetTempCelsius,
    isRunning,
  };
}
