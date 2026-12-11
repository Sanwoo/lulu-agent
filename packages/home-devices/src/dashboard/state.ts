import type { RawHomeEntityRecord } from "../types.js";

/** 实体状态读取与单位归一。 */
export function normalizeCelsius(value: number, unit: string, isRoomOrApplianceTemp = true): number {
  const trimmedUnit = unit.trim();
  if (/°f|fahrenheit|华氏/i.test(trimmedUnit)) {
    return Math.round((((value - 32) * 5) / 9) * 10) / 10;
  }
  if (isRoomOrApplianceTemp && !/°c|celsius|摄氏/i.test(trimmedUnit) && value > 60 && value <= 212) {
    return Math.round((((value - 32) * 5) / 9) * 10) / 10;
  }
  return Math.round(value * 10) / 10;
}
export function numericState(record: RawHomeEntityRecord | undefined): number | undefined {
  const raw = record?.snapshot?.state;
  if (raw === undefined || raw === null) return undefined;
  const trimmed = String(raw).trim();
  if (!trimmed || trimmed === "unavailable" || trimmed === "unknown") return undefined;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}
export function stringState(record: RawHomeEntityRecord | undefined): string | undefined {
  const raw = record?.snapshot?.state;
  if (raw === undefined || raw === null) return undefined;
  const trimmed = String(raw).trim();
  if (!trimmed || trimmed === "unavailable" || trimmed === "unknown") return undefined;
  return trimmed;
}
export function isEntityOnline(record: RawHomeEntityRecord): boolean {
  if (!record.snapshot) return true;
  const st = String(record.snapshot.state ?? "").toLowerCase();
  return st !== "unavailable" && st !== "unknown";
}
export function entityLabelText(record: RawHomeEntityRecord): string {
  return `${record.original_name ?? ""} ${record.friendly_name ?? ""} ${record.entity_id}`.trim();
}
export function isAuxiliaryOrConfigSwitch(record: RawHomeEntityRecord): boolean {
  const orig = (record.original_name ?? "").trim();
  const label = entityLabelText(record);
  if (orig.startsWith("*")) return true;
  if (record.entity_category === "config" || record.entity_category === "diagnostic") return true;
  return /禁用|指示灯|童锁|防闪烁|点动|灵动|互锁|转无线|无线开关|自动保温|延长保温|休眠|遮蔽|移动侦测|追踪|巡航|水印|扫风|摇头|摆风|直吹|辅热|除菌|干燥|负离子|地毯|翻滚|提示音|蜂鸣|静音|除氯|速冷|煮沸|节能|屏幕|宽动态|全彩|disable|child_lock|physical_controls_locked|indicator|watermark|motion_detection|motion_tracking|sleep|swing|straight_blowing|heater|dryer|eco|anion|alarm|mute|auto_keep_warm|dechlorination|rapid_cooling|over_boiling|screen|wdr|glimmer_full_color/i.test(
    label,
  );
}
