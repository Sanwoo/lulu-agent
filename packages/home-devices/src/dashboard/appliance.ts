import type {
  ApplianceActionTrigger,
  ApplianceArchetype,
  ApplianceIconKind,
  RawHomeEntityRecord,
} from "../types.js";
import { entityLabelText, isAuxiliaryOrConfigSwitch } from "./state.js";
import type { HomeLang } from "./text.js";

/** 设备分类与基础能力辅助。 */
export function classifyAppliance(
  deviceName: string,
  model: string,
  records: RawHomeEntityRecord[],
): { archetype: ApplianceArchetype; icon: ApplianceIconKind } {
  const nameAndModel = `${deviceName} ${model}`.toLowerCase();
  const combined = `${nameAndModel} ${records.map((r) => r.entity_id).join(" ")}`.toLowerCase();

  if (/camera|监控|摄像头|摄像机/.test(combined)) {
    return { archetype: "vision_security", icon: "camera" };
  }
  if (/cateye|doorbell|门铃|猫眼/.test(combined)) {
    return { archetype: "vision_security", icon: "bell" };
  }
  if (/\.lock\.|^lock\.|门锁/.test(combined)) {
    return { archetype: "vision_security", icon: "lock" };
  }

  if (/cooker|电饭煲|压力锅/.test(combined)) {
    return { archetype: "cycle_appliance", icon: "cooker" };
  }
  if (/microwave|oven|微烤|微波炉|烤箱/.test(combined)) {
    return { archetype: "cycle_appliance", icon: "microwave" };
  }
  if (/dishwasher|洗碗机/.test(combined)) {
    return { archetype: "cycle_appliance", icon: "dishwasher" };
  }
  if (/washer|洗衣机/.test(combined)) {
    return { archetype: "cycle_appliance", icon: "washer" };
  }
  if (/vacuum|扫地|拖地/.test(combined)) {
    return { archetype: "cycle_appliance", icon: "vacuum" };
  }

  if (/kettle|电热水瓶|烧水壶|恒温壶/.test(combined)) {
    return { archetype: "climate", icon: "kettle" };
  }
  if (/blanket|电热毯|水暖毯/.test(combined)) {
    return { archetype: "climate", icon: "blanket" };
  }
  if (/derh|dehumidifier|除湿机/.test(combined)) {
    return { archetype: "climate", icon: "dehumidifier" };
  }
  if (/airp|purifier|净化器|新风/.test(combined)) {
    return { archetype: "climate", icon: "purifier" };
  }
  if (/airc|空调/.test(combined) || records.some((r) => r.domain === "climate")) {
    return { archetype: "climate", icon: "ac" };
  }
  if (/\.fan\.|风扇|循环扇/.test(combined) || records.some((r) => r.domain === "fan")) {
    return { archetype: "climate", icon: "fan" };
  }

  if (/\.tv\.|电视/.test(combined)) {
    return { archetype: "media", icon: "tv" };
  }
  if (/speaker|音箱|小爱/.test(combined) || records.some((r) => r.domain === "media_player")) {
    return { archetype: "media", icon: "speaker" };
  }

  if (/feeder|喂食器/.test(combined)) {
    return { archetype: "sensor_pet", icon: "feeder" };
  }
  if (/waterer|饮水机/.test(combined)) {
    return { archetype: "sensor_pet", icon: "waterer" };
  }
  if (/router|路由/.test(combined) && !/插座/.test(deviceName)) {
    return { archetype: "sensor_pet", icon: "router" };
  }

  // Pure environmental/occupancy sensors & thermometers must be classified before light/plug checks
  // (e.g. occupancy sensors have a `config` indicator light; `冰箱温度计` contains `冰箱`).
  if (/sensor|airm|传感器|温度计|温湿度|人体|人在|存在|门窗|检测仪|检测器/.test(nameAndModel)) {
    return { archetype: "sensor_pet", icon: "sensor" };
  }

  // Multi-gang switch detection: >= 2 non-diagnostic switch entities for left/middle/right keys
  const gangCandidates = records.filter(
    (r) =>
      r.domain === "switch" &&
      r.entity_category !== "config" &&
      r.entity_category !== "diagnostic" &&
      !/转无线|无线开关|mode_p_|防闪烁|互锁|指示灯/i.test(entityLabelText(r)) &&
      /左键|中键|右键|键1|键2|键3|left|middle|right|channel_[123]/i.test(entityLabelText(r)),
  );
  if (gangCandidates.length >= 2 || /meshk3|三键|双键|墙壁开关/.test(combined)) {
    return { archetype: "lighting_power", icon: "switch_gang" };
  }

  const hasPrimaryLight = records.some(
    (r) =>
      r.domain === "light" &&
      r.entity_category !== "config" &&
      r.entity_category !== "diagnostic" &&
      !/indicator|指示灯/i.test(entityLabelText(r)),
  );
  if (hasPrimaryLight || /light|lamp|吸顶灯|台灯|夜灯|射灯|灯带|灯$/.test(deviceName.toLowerCase())) {
    if (/台灯|夜灯|desk_lamp|\.light\.lite|lamp\d+/i.test(combined)) {
      return { archetype: "lighting_power", icon: "desk_lamp" };
    }
    return { archetype: "lighting_power", icon: "light" };
  }

  const hasPrimarySwitch = records.some(
    (r) => r.domain === "switch" && !isAuxiliaryOrConfigSwitch(r),
  );
  if (
    hasPrimarySwitch ||
    /plug|outlet|switch|插座|开关|底座|电脑|冰箱|水阀/.test(combined)
  ) {
    return { archetype: "lighting_power", icon: "plug" };
  }

  return { archetype: "sensor_pet", icon: "sensor" };
}
export function cleanGangLabel(
  record: RawHomeEntityRecord,
  index: number,
  lang: HomeLang = "zh-CN",
): string {
  const raw = (record.original_name ?? record.friendly_name ?? "").trim();
  const keyLabel = (key: "左" | "中" | "右", zh: string, en: string) => {
    const prefix = raw.replace(new RegExp(`开关|\\s*${zh}.*$`, "g"), "").trim();
    return lang === "en-US" ? (prefix ? `${en} · ${prefix}` : en) : prefix ? `${key}·${prefix}` : zh;
  };
  if (/左键/.test(raw)) return keyLabel("左", "左键", "Left");
  if (/中键/.test(raw)) return keyLabel("中", "中键", "Middle");
  if (/右键/.test(raw)) return keyLabel("右", "右键", "Right");
  return lang === "en-US" ? `Button ${index + 1}` : `按键 ${index + 1}`;
}
export function findPrimaryPowerEntity(records: RawHomeEntityRecord[]): RawHomeEntityRecord | undefined {
  const nonConfig = records.filter(
    (r) => r.entity_category !== "config" && r.entity_category !== "diagnostic",
  );
  const pool = nonConfig.length > 0 ? nonConfig : records;
  const domainPriority = ["light", "climate", "humidifier", "fan", "vacuum", "media_player", "switch"];

  for (const dom of domainPriority) {
    const rawMatches = pool.filter((r) => r.domain === dom);
    if (rawMatches.length === 0) continue;

    // Filter out auxiliary/config switches or indicator lights so we never bind main power to "Voice Disable" or "Child Lock"
    const cleanMatches =
      dom === "switch" || dom === "light"
        ? rawMatches.filter((r) => !isAuxiliaryOrConfigSwitch(r))
        : rawMatches;
    if (cleanMatches.length === 0) continue;

    const controllableMatches = cleanMatches.filter(
      (r) => r.supported_features.includes("turn_on") || r.supported_features.includes("turn_off"),
    );
    const candidates = controllableMatches.length > 0 ? controllableMatches : cleanMatches;

    const preferredByIdOrName =
      candidates.find((r) => /_s2_p1_on$|_on_p_2_1$|_on_p_\d+_1$|_power$/i.test(r.entity_id)) ??
      candidates.find((r) =>
        /^(开关|开关\s*开关|开关\s*按键|按键|电源|.*开关$|.*电源$|.*switch status$)/i.test(
          (r.original_name ?? r.friendly_name ?? "").trim(),
        ),
      );
    return preferredByIdOrName ?? candidates[0];
  }
  return undefined;
}
const EN_ACTION_LABELS: Record<string, string> = {
  开始: "Start",
  暂停: "Pause",
  "取消/保温": "Cancel / keep warm",
  清新抖散: "Fresh shake",
  启动: "Start",
  停止: "Stop",
  清扫: "Clean",
  "回充/出仓": "Dock / eject",
  回充: "Dock",
  集尘: "Collect dust",
  洗拖布: "Wash mop",
  烘干: "Dry",
  定位: "Locate",
  开始加热: "Start heating",
  重置滤芯: "Reset filter",
  左转: "Turn left",
  右转: "Turn right",
  切换开关: "Toggle",
  称重校准: "Calibrate",
  重置干燥剂: "Reset desiccant",
  立即出粮: "Dispense now",
  唤醒: "Wake",
  播放音乐: "Play music",
  播放: "Play",
  开机: "Power on",
  停闹钟: "Stop alarm",
  关机: "Power off",
  上一曲: "Previous",
  下一曲: "Next",
  首页: "Home",
  返回: "Back",
  菜单: "Menu",
};
export function buildActionTriggers(
  records: RawHomeEntityRecord[],
  icon: ApplianceIconKind,
  lang: HomeLang = "zh-CN",
): ApplianceActionTrigger[] {
  const triggers = buildActionTriggersZh(records, icon);
  if (lang === "zh-CN") return triggers;
  return triggers.map((trigger) => ({
    ...trigger,
    label: EN_ACTION_LABELS[trigger.label] ?? trigger.label,
  }));
}
function buildActionTriggersZh(
  records: RawHomeEntityRecord[],
  icon: ApplianceIconKind,
): ApplianceActionTrigger[] {
  const triggers: ApplianceActionTrigger[] = [];
  const addTrigger = (trigger: ApplianceActionTrigger) => {
    if (triggers.some((t) => t.label === trigger.label)) return;
    triggers.push(trigger);
  };

  for (const r of records) {
    if (r.domain !== "button" && r.domain !== "notify") continue;
    if (
      !r.supported_features.includes("press") &&
      !r.supported_features.includes("send_message") &&
      !r.supported_features.includes("turn_on")
    ) {
      continue;
    }
    const text = entityLabelText(r);
    if (!text) continue;

    if (icon === "cooker" || icon === "microwave") {
      if (/开始煮饭|开始烹饪|开始|启动|start[_\s]*cook/i.test(text)) {
        addTrigger({
          id: r.entity_id,
          label: "开始",
          entityId: r.entity_id,
          domain: r.domain,
          service: r.domain === "button" ? "press" : "send_message",
          tone: "primary",
          iconKey: "play",
        });
      } else if (/暂停|pause/i.test(text)) {
        addTrigger({
          id: r.entity_id,
          label: "暂停",
          entityId: r.entity_id,
          domain: r.domain,
          service: r.domain === "button" ? "press" : "send_message",
          iconKey: "pause",
        });
      } else if (/取消|停止|cancel[_\s]*cook|stop/i.test(text)) {
        addTrigger({
          id: r.entity_id,
          label: "取消/保温",
          entityId: r.entity_id,
          domain: r.domain,
          service: r.domain === "button" ? "press" : "send_message",
          iconKey: "stop",
        });
      }
    } else if (icon === "washer" || icon === "dishwasher") {
      if (/清新抖散|启动抖散|shake[_-\s]*disperse/i.test(text)) {
        addTrigger({
          id: r.entity_id,
          label: "清新抖散",
          entityId: r.entity_id,
          domain: r.domain,
          service: r.domain === "button" ? "press" : "send_message",
          iconKey: "refresh",
        });
      } else if (/开始洗涤|开始洗碗|开始|启动|start[_\s]*wash/i.test(text) && !/清洁|插件|抖散/i.test(text)) {
        addTrigger({
          id: r.entity_id,
          label: "启动",
          entityId: r.entity_id,
          domain: r.domain,
          service: r.domain === "button" ? "press" : "send_message",
          tone: "primary",
          iconKey: "play",
        });
      } else if (/暂停|pause/i.test(text)) {
        addTrigger({
          id: r.entity_id,
          label: "暂停",
          entityId: r.entity_id,
          domain: r.domain,
          service: "press",
          iconKey: "pause",
        });
      } else if (/停止洗涤|停止洗碗|停止|stop[_\s]*wash/i.test(text) && !/抖散|清洁/i.test(text)) {
        addTrigger({
          id: r.entity_id,
          label: "停止",
          entityId: r.entity_id,
          domain: r.domain,
          service: "press",
          iconKey: "stop",
        });
      }
    } else if (icon === "vacuum") {
      if (/开始清扫|start[_\s]*sweep/i.test(text)) {
        addTrigger({
          id: r.entity_id,
          label: "清扫",
          entityId: r.entity_id,
          domain: r.domain,
          service: "press",
          tone: "primary",
          iconKey: "play",
        });
      } else if (/暂停清扫|pause[_\s]*sweep|\bpause\b/i.test(text)) {
        addTrigger({
          id: r.entity_id,
          label: "暂停",
          entityId: r.entity_id,
          domain: r.domain,
          service: "press",
          iconKey: "pause",
        });
      } else if (/停止清扫|stop[_\s]*sweep/i.test(text)) {
        addTrigger({
          id: r.entity_id,
          label: "停止",
          entityId: r.entity_id,
          domain: r.domain,
          service: "press",
          iconKey: "stop",
        });
      } else if (/充电|回充|出仓|start[_\s]*charge/i.test(text)) {
        addTrigger({
          id: r.entity_id,
          label: /出仓|eject/i.test(text) ? "回充/出仓" : "回充",
          entityId: r.entity_id,
          domain: r.domain,
          service: "press",
          iconKey: "dock",
        });
      } else if (/开始集尘|dust[_\s]*collect|start[_\s]*dust/i.test(text)) {
        addTrigger({
          id: r.entity_id,
          label: "集尘",
          entityId: r.entity_id,
          domain: r.domain,
          service: "press",
          iconKey: "dust",
        });
      } else if (/开始洗拖布|mop[_\s]*wash/i.test(text)) {
        addTrigger({
          id: r.entity_id,
          label: "洗拖布",
          entityId: r.entity_id,
          domain: r.domain,
          service: "press",
          iconKey: "wash",
        });
      } else if (/开始烘干|start[_\s]*dry/i.test(text)) {
        addTrigger({
          id: r.entity_id,
          label: "烘干",
          entityId: r.entity_id,
          domain: r.domain,
          service: "press",
          iconKey: "dry",
        });
      } else if (/定位机器人|查找|identify/i.test(text)) {
        addTrigger({
          id: r.entity_id,
          label: "定位",
          entityId: r.entity_id,
          domain: r.domain,
          service: "press",
          iconKey: "locate",
        });
      }
    } else if (icon === "kettle") {
      if (/开始加热|煮沸|开始烹饪|start[_\s]*(?:heat|cook)/i.test(text)) {
        addTrigger({
          id: r.entity_id,
          label: "开始加热",
          entityId: r.entity_id,
          domain: r.domain,
          service: "press",
          tone: "primary",
          iconKey: "play",
        });
      } else if (/停止加热|停止|取消|stop[_\s]*heat|cancel[_\s]*cook/i.test(text)) {
        addTrigger({
          id: r.entity_id,
          label: "停止",
          entityId: r.entity_id,
          domain: r.domain,
          service: "press",
          iconKey: "stop",
        });
      }
    } else if (icon === "purifier" || icon === "waterer") {
      if (/重置滤芯|重置滤网|reset[_\s]*filter/i.test(text)) {
        addTrigger({
          id: r.entity_id,
          label: "重置滤芯",
          entityId: r.entity_id,
          domain: r.domain,
          service: "press",
          iconKey: "refresh",
        });
      }
    } else if (icon === "fan") {
      if (/向左转|左转|turn[_\s]*left/i.test(text)) {
        addTrigger({
          id: r.entity_id,
          label: "左转",
          entityId: r.entity_id,
          domain: r.domain,
          service: "press",
          iconKey: "refresh",
        });
      } else if (/向右转|右转|turn[_\s]*right/i.test(text)) {
        addTrigger({
          id: r.entity_id,
          label: "右转",
          entityId: r.entity_id,
          domain: r.domain,
          service: "press",
          iconKey: "refresh",
        });
      }
    } else if (icon === "light" || icon === "desk_lamp") {
      if (/翻转|切换|toggle/i.test(text)) {
        addTrigger({
          id: r.entity_id,
          label: "切换开关",
          entityId: r.entity_id,
          domain: r.domain,
          service: "press",
          iconKey: "power",
        });
      }
    } else if (icon === "feeder") {
      if (/称重.*校准|calibrate/i.test(text)) {
        addTrigger({
          id: r.entity_id,
          label: "称重校准",
          entityId: r.entity_id,
          domain: r.domain,
          service: "press",
          iconKey: "refresh",
        });
      } else if (/重置干燥剂|reset[_-\s]*desiccant/i.test(text)) {
        addTrigger({
          id: r.entity_id,
          label: "重置干燥剂",
          entityId: r.entity_id,
          domain: r.domain,
          service: "press",
          iconKey: "refresh",
        });
      } else if (/出粮|手动喂食|立即喂食|pet[_-\s]*food[_-\s]*out/i.test(text)) {
        addTrigger({
          id: r.entity_id,
          label: "立即出粮",
          entityId: r.entity_id,
          domain: r.domain,
          service: r.domain === "button" ? "press" : "send_message",
          tone: "primary",
          iconKey: "dispense",
        });
      }
    } else if (icon === "tv" || icon === "speaker") {
      if (/开机|唤醒|播放音乐|wake[_\s]*up|play[_\s]*music|\bplay\b/i.test(text)) {
        addTrigger({
          id: r.entity_id,
          label: /唤醒|wake/i.test(text) ? "唤醒" : /音乐|music/i.test(text) ? "播放音乐" : /play/i.test(text) ? "播放" : "开机",
          entityId: r.entity_id,
          domain: r.domain,
          service: "press",
          tone: "primary",
          iconKey: "play",
        });
      } else if (/关机|暂停|停止闹钟|stop[_\s]*alarm|\bpause\b/i.test(text)) {
        addTrigger({
          id: r.entity_id,
          label: /闹钟|alarm/i.test(text) ? "停闹钟" : /关机/i.test(text) ? "关机" : "暂停",
          entityId: r.entity_id,
          domain: r.domain,
          service: "press",
          iconKey: "pause",
        });
      } else if (/首页|返回|菜单|上一曲|下一曲|previous|next/i.test(text)) {
        const shortLabel = /上一曲|previous/i.test(text)
          ? "上一曲"
          : /下一曲|next/i.test(text)
            ? "下一曲"
            : /首页/i.test(text)
              ? "首页"
              : /返回/i.test(text)
                ? "返回"
                : "菜单";
        addTrigger({ id: r.entity_id, label: shortLabel, entityId: r.entity_id, domain: r.domain, service: "press" });
      }
    }
  }

  return triggers;
}

/**
 * Translate MIoT / HA vacuum status codes (including raw integers like `13` or `14`)
 * into clean, unambiguous human-readable states.
 */
