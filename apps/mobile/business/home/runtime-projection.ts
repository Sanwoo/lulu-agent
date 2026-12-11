import type { JsonObject } from "@lulu/contracts";
import type { ApplianceControlPrimitive, HomeSourceId } from "@lulu/home-devices";
import type { AppLocale } from "../../shared/i18n/messages.js";
import { createBareStageError } from "../../shared/stage-error.js";

/** 家居能力到语音/工具协议的投影。 */
export interface HomeCapability {
  controlId: string;
  kind: ApplianceControlPrimitive["kind"];
  label: string;
  controllable: boolean;
  value?: string | number | boolean;
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  options?: Array<{ value: string; label: string }>;
  service?: { domain: string; service: string; serviceData?: Record<string, unknown> };
}
export interface HomeCapabilityDevice {
  applianceId: string;
  deviceId: string;
  name: string;
  room: string;
  source: HomeSourceId;
  sourceLabel: string;
  online: boolean;
  active: boolean;
  simulation: boolean;
  telemetry: Array<{ label: string; value: string; unit?: string }>;
  controls: HomeCapability[];
}
export interface HomeCapabilityListResult {
  total: number;
  next_offset: number | null;
  devices: HomeCapabilityDevice[];
  connectionId: string | null;
  simulation: boolean;
  instruction: string;
}
export function projectCapability(control: ApplianceControlPrimitive): HomeCapability {
  const base = { controlId: control.id, label: control.label };
  switch (control.kind) {
    case "metric":
      return { ...base, kind: "metric", controllable: false, value: control.value, ...(control.unit ? { unit: control.unit } : {}) };
    case "toggle":
      return { ...base, kind: "toggle", controllable: control.controllable, value: control.isOn };
    case "range":
      return { ...base, kind: "range", controllable: control.controllable, value: control.value,
        min: control.min, max: control.max, step: control.step, ...(control.unit ? { unit: control.unit } : {}) };
    case "choice":
      return { ...base, kind: "choice", controllable: control.controllable, value: control.currentValue,
        options: control.options.map(option => ({ value: option.value, label: option.label })) };
    case "action":
      return { ...base, kind: "action", controllable: true,
        service: { domain: control.domain, service: control.service,
          ...(control.serviceData ? { serviceData: control.serviceData } : {}) } };
  }
}

/** Realtime providers may stringify scalar targets; convert to the value the page control expects. */
export function coerceControlValue(control: ApplianceControlPrimitive, value: unknown): unknown {
  if (typeof value === "string" && ["None", "none", "null", ""].includes(value)) return undefined;
  if (control.kind === "action" || control.kind === "metric") return undefined;
  if (control.kind === "toggle" && typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["true", "on", "1", "开", "打开"].includes(normalized)) return true;
    if (["false", "off", "0", "关", "关闭"].includes(normalized)) return false;
    return value;
  }
  if (control.kind === "range" && typeof value === "string" && value.trim()) {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : value;
  }
  if (control.kind === "choice" && typeof value === "number") return String(value);
  return value;
}
export function homeTargetError(code: string, message: string, diagnostics?: JsonObject) {
  return createBareStageError({ stage: "home.target_resolution", reason: message }, { code, diagnostics });
}
export function cameraCaptureError(code: string, message: string) {
  return createBareStageError({ stage: "camera.capture", reason: message }, { code });
}
