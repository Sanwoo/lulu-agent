import type {
  ApplianceIconKind,
  RawHomeEntityRecord,
  TelemetryMetric,
} from "../types.js";
import {
  entityLabelText,
  normalizeCelsius,
  numericState,
  stringState,
} from "./state.js";
import type { HomeLang } from "./text.js";

const EN_AIR_QUALITY_BADGES: Record<string, string> = {
  优: "Excellent",
  良: "Good",
  中: "Moderate",
  差: "Poor",
  重度: "Severe",
};
const EN_TELEMETRY_LABELS: Record<string, string> = {
  power: "Power",
  energy: "Energy",
  temperature: "Temperature",
  humidity: "Humidity",
  co2: "CO₂",
  pm25: "PM2.5",
  tvoc: "TVOC",
  hcho: "Formaldehyde",
  pet_eaten: "Eaten today",
  food_level: "Food level",
  food_status: "Dispensing",
  water_count: "Water today",
  water_level: "Water tank",
  battery: "Battery",
  desiccant_life: "Desiccant left",
  filter_life: "Filter life",
  softener: "Softener salt",
  occupancy: "Presence",
  lux: "Light",
  download: "Download",
  clients: "Clients",
};
const EN_TELEMETRY_VALUES: Record<string, Record<string, string>> = {
  food_level: { 余粮不足: "Low", 余粮充足: "OK" },
  food_status: { 出粮异常: "Jammed", 出粮顺畅: "Smooth" },
  water_level: { 缺水需补: "Low", 水量充足: "OK" },
  softener: { 软水盐不足: "Low", 充足: "OK" },
  occupancy: { 有人: "Occupied", 无人: "Clear" },
};

/** 从传感器记录里汇总可展示的遥测指标。 */
export function normalizeAirQualityBadge(
  raw: string | undefined,
  lang: HomeLang = "zh-CN",
): string | undefined {
  const zh = normalizeAirQualityBadgeZh(raw);
  return lang === "en-US" && zh ? EN_AIR_QUALITY_BADGES[zh] ?? zh : zh;
}
function normalizeAirQualityBadgeZh(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();
  if (lower === "excellent" || lower === "great" || trimmed === "优" || trimmed === "0" || trimmed === "1") {
    return "优";
  }
  if (lower === "good" || lower === "fine" || trimmed === "良" || trimmed === "2") {
    return "良";
  }
  if (lower === "moderate" || lower === "normal" || trimmed === "中" || trimmed === "3") {
    return "中";
  }
  if (lower === "poor" || lower === "pollution" || trimmed === "差" || trimmed === "劣" || trimmed === "4") {
    return "差";
  }
  if (lower === "heavy" || lower === "severe" || trimmed === "重度" || trimmed === "5") {
    return "重度";
  }
  return undefined;
}
export function extractTelemetry(
  records: RawHomeEntityRecord[],
  icon?: ApplianceIconKind,
  deviceId?: string,
  lang: HomeLang = "zh-CN",
): TelemetryMetric[] {
  const metrics = extractTelemetryZh(records, icon, deviceId);
  if (lang === "zh-CN") return metrics;
  return metrics.map((metric) => {
    const value = EN_TELEMETRY_VALUES[metric.key]?.[metric.value] ??
      (metric.key === "water_count" && /^(.+)次$/.exec(metric.value)
        ? `${/^(.+)次$/.exec(metric.value)![1]} times`
        : metric.key === "clients"
          ? metric.value.replace(/台$/, "")
          : metric.value);
    const badge = metric.badge ? EN_AIR_QUALITY_BADGES[metric.badge] ?? metric.badge : undefined;
    return {
      ...metric,
      label: EN_TELEMETRY_LABELS[metric.key] ?? metric.label,
      value,
      ...(badge ? { badge } : {}),
    };
  });
}
function extractTelemetryZh(
  records: RawHomeEntityRecord[],
  icon?: ApplianceIconKind,
  deviceId?: string,
): TelemetryMetric[] {
  const metrics: TelemetryMetric[] = [];
  const addMetric = (
    key: string,
    label: string,
    val: string,
    num?: number,
    unit?: string,
    badge?: string,
  ) => {
    if (metrics.some((m) => m.key === key)) return;
    metrics.push({
      key,
      label,
      value: val,
      numericValue: num,
      unit,
      ...(badge ? { badge } : {}),
      ...(deviceId ? { sourceDeviceId: deviceId } : {}),
    });
  };

  // Detect same-device air quality grade sensor if present
  const sameDeviceAirQualityRec = records.find(
    (r) =>
      r.domain === "sensor" &&
      !/pm2|co2|tvoc|hcho/i.test(entityLabelText(r)) &&
      /air_quality|空气质量/i.test(entityLabelText(r)),
  );
  const sameDeviceAirQualityBadge = normalizeAirQualityBadge(stringState(sameDeviceAirQualityRec));

  // Sort non-diagnostic records first so primary sensors take precedence over `*` diagnostic sensors
  const sortedRecords = [...records].sort((a, b) => {
    const aDiag = (a.original_name ?? "").startsWith("*") || a.entity_category === "diagnostic" ? 1 : 0;
    const bDiag = (b.original_name ?? "").startsWith("*") || b.entity_category === "diagnostic" ? 1 : 0;
    return aDiag - bDiag;
  });

  for (const r of sortedRecords) {
    if (r.domain !== "sensor" && r.domain !== "binary_sensor" && r.domain !== "number") continue;
    const label = entityLabelText(r);
    const num = numericState(r);
    const str = stringState(r);
    const unit = String(r.snapshot?.attributes?.unit_of_measurement ?? "");

    if (/实时功率|electric_power|\bpower\b/i.test(label) && !/耗电|power_consumption/.test(label)) {
      const v = num !== undefined ? Math.round(num * 10) / 10 : 0;
      addMetric("power", "实时功率", `${v}W`, v, "W");
    } else if (/耗电量|power_consumption|energy/i.test(label)) {
      if (num !== undefined && num >= 0) {
        const v = Math.round(num * 100) / 100;
        addMetric("energy", "耗电量", `${v}kWh`, v, "kWh");
      }
    } else if (
      /温度|temperature/i.test(label) &&
      !/色温|目标|设定|沸点|保温|室外管温|outdoor_pipe/i.test(label)
    ) {
      if (num !== undefined) {
        // Ignore dummy 0°C chip temperature sensors on smart plugs/switches
        if ((icon === "plug" || icon === "switch_gang") && num === 0) continue;
        const isCookerOrKettle = icon === "cooker" || icon === "kettle" || icon === "microwave";
        const celsius = normalizeCelsius(num, unit, !isCookerOrKettle);
        addMetric("temperature", "温度", `${celsius}°C`, celsius, "°C");
      }
    } else if (/湿度|humidity/i.test(label) && !/目标/.test(label)) {
      if (num !== undefined && num > 0 && num <= 100) {
        const rounded = Math.round(num);
        addMetric("humidity", "湿度", `${rounded}%`, rounded, "%");
      }
    } else if (/co2|二氧化碳/i.test(label)) {
      if (num !== undefined && num > 0) {
        const rounded = Math.round(num);
        addMetric("co2", "CO₂", `${rounded}ppm`, rounded, "ppm");
      }
    } else if (/pm2\.?5|pm25/i.test(label) && unit !== "%") {
      if (num !== undefined && num >= 0) {
        const rounded = Math.round(num);
        addMetric("pm25", "PM2.5", `${rounded}`, rounded, unit || "μg/m³", sameDeviceAirQualityBadge);
      }
    } else if (/tvoc/i.test(label) && num !== undefined) {
      addMetric("tvoc", "TVOC", `${num}${unit}`, num, unit);
    } else if (/hcho|甲醛/i.test(label) && num !== undefined) {
      addMetric("hcho", "甲醛", `${num}${unit}`, num, unit);
    } else if (/今日已进食|宠物进食量|eaten/i.test(label)) {
      const allEatenNums = sortedRecords
        .filter((cand) => /今日已进食|宠物进食量|eaten/i.test(entityLabelText(cand)))
        .map((cand) => numericState(cand))
        .filter((v): v is number => v !== undefined && Number.isFinite(v));
      const v = allEatenNums.length > 0 ? Math.max(...allEatenNums) : (num ?? 0);
      addMetric("pet_eaten", "今日进食", `${v}g`, v, "g");
    } else if (/pet.food.left.level|余粮/i.test(label) && str !== undefined) {
      const isLow = /low|1|不足|缺粮|empty/i.test(str);
      addMetric("food_level", "余粮状态", isLow ? "余粮不足" : "余粮充足", isLow ? 0 : 1);
    } else if (/food.stuck.status|卡粮/i.test(label) && str !== undefined) {
      const stuck = /abnormal|1|卡粮|异常/i.test(str);
      addMetric("food_status", "出粮状态", stuck ? "出粮异常" : "出粮顺畅", stuck ? 0 : 1);
    } else if (/出水次数|day.out.water.times/i.test(label)) {
      const v = num ?? 0;
      addMetric("water_count", "今日出水", `${v}次`, v);
    } else if (/water.shortage|缺水/i.test(label) && str !== undefined) {
      const shortage = /^(on|true|1|yes|缺水)$/i.test(str);
      addMetric("water_level", "储水状态", shortage ? "缺水需补" : "水量充足", shortage ? 0 : 1);
    } else if (/电池电量|battery_level|\bbattery\b/i.test(label) && r.domain === "sensor" && num !== undefined) {
      const pct = Math.max(0, Math.min(100, Math.round(num)));
      addMetric("battery", "电量", `${pct}%`, pct, "%");
    } else if (/干燥剂.*寿命|desiccant.*left.*level/i.test(label) && num !== undefined) {
      const pct = Math.max(0, Math.min(100, Math.round(num)));
      addMetric("desiccant_life", "干燥剂剩余", `${pct}%`, pct, "%");
    } else if (/滤芯.*寿命|滤网.*寿命|filter.*life.*level/i.test(label) && num !== undefined) {
      const pct = Math.max(0, Math.min(100, Math.round(num)));
      addMetric("filter_life", "滤芯寿命", `${pct}%`, pct, "%");
    } else if (/water.softener|软水盐/i.test(label) && str !== undefined) {
      const lowSalt = /low|1|缺盐|不足/i.test(str);
      addMetric("softener", "软水盐", lowSalt ? "软水盐不足" : "充足", lowSalt ? 0 : 1);
    } else if (/人在|有人|occupancy|motion/i.test(label) && (r.domain === "binary_sensor" || /occupancy.status/i.test(label))) {
      const occupied = str === "on" || str === "true" || str === "detected" || str === "One" || str === "1";
      addMetric("occupancy", "感知", occupied ? "有人" : "无人", occupied ? 1 : 0);
    } else if (/光照度|illumination/i.test(label) && num !== undefined) {
      addMetric("lux", "光照", `${Math.round(num)}lx`, Math.round(num), "lx");
    } else if (/下载速度|download/i.test(label) && num !== undefined) {
      addMetric("download", "下载", `${num}${unit || "KB/s"}`, num);
    } else if (/连接设备|connected/i.test(label) && num !== undefined) {
      addMetric("clients", "终端数", `${num}台`, num);
    }
  }

  return metrics;
}
