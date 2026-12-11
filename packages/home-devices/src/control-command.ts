import type { ApplianceControlPrimitive } from "./types.js";

/** Command shape shared by the page controls and the Pi/realtime home tools. */
export interface ApplianceControlCommand {
  entity_id: string;
  domain: string;
  service: string;
  service_data?: Record<string, unknown>;
}

function invalid(message: string): Error {
  return Object.assign(new Error(message), {
    code: "home_control_value_invalid",
    stage: "home.capability_control",
  });
}

/**
 * Converts one page control primitive plus the user's target value into the exact
 * Home Assistant / MIoT command the page would send. Pure and side-effect free.
 */
export function applianceControlCommand(
  control: ApplianceControlPrimitive,
  target?: unknown,
): { command: ApplianceControlCommand; targetValue?: unknown } {
  switch (control.kind) {
    case "metric":
      throw Object.assign(new Error(`${control.label} 是只读读数`), {
        code: "unsupported_home_command",
        stage: "home.capability_control",
      });
    case "action":
      if (!control.service) throw invalid(`${control.label} 缺少执行动作`);
      return {
        command: {
          entity_id: control.entityId,
          domain: control.domain,
          service: control.service,
          ...(control.serviceData ? { service_data: control.serviceData } : {}),
        },
      };
    case "toggle": {
      if (typeof target !== "boolean") throw invalid(`${control.label} 需要 true 或 false`);
      const serviceData = target ? control.serviceDataOn : control.serviceDataOff;
      return {
        command: {
          entity_id: control.entityId,
          domain: control.domain,
          service: target ? control.serviceOn ?? "turn_on" : control.serviceOff ?? "turn_off",
          ...(serviceData ? { service_data: serviceData } : {}),
        },
        targetValue: target,
      };
    }
    case "range": {
      if (typeof target !== "number" || !Number.isFinite(target)) {
        throw invalid(`${control.label} 需要 ${control.min}–${control.max}${control.unit ?? ""} 的数值`);
      }
      const step = control.step > 0 ? control.step : 1;
      const clamped = Math.max(control.min, Math.min(control.max, Math.round(target / step) * step));
      if (control.domain === "light" && control.parameterKey === "brightness_pct") {
        return {
          command: {
            entity_id: control.entityId,
            domain: "light",
            service: "turn_on",
            service_data: { brightness: Math.max(1, Math.min(255, Math.round(clamped * 255 / 100))) },
          },
          targetValue: clamped,
        };
      }
      return {
        command: {
          entity_id: control.entityId,
          domain: control.domain,
          service: control.service,
          service_data: { [control.parameterKey]: clamped },
        },
        targetValue: clamped,
      };
    }
    case "choice": {
      if (typeof target !== "string") throw invalid(`${control.label} 需要一个选项值`);
      const option = control.options.find(item => item.value === target)
        ?? control.options.find(item => item.label === target);
      if (!option) throw invalid(`${control.label} 没有选项 ${target}`);
      const numeric = control.parameterKey === "percentage" || control.service === "set_percentage";
      if (numeric && !Number.isFinite(Number(option.value))) throw invalid(`${control.label} 的选项不是数字`);
      const value = numeric ? Number(option.value) : option.value;
      return {
        command: {
          entity_id: control.entityId,
          domain: control.domain,
          service: control.service,
          service_data: { [control.parameterKey]: value },
        },
        targetValue: option.value,
      };
    }
  }
}
