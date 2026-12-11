import type {
  ApplianceActionTrigger,
  ApplianceCapabilities,
  ApplianceIconKind,
  HomeSourceId,
  RawHomeEntityRecord,
  TelemetryMetric,
} from "../types.js";
import { translateOptionLabel, translateSwitchLabel } from "./labels.js";
import { entityLabelText, numericState, stringState } from "./state.js";
import { text, type HomeLang } from "./text.js";

export interface VisionStatus {
  isActive: boolean;
  statusBadge: string;
  conciseSubtitle: string;
}

/** Applies the camera / doorbell / smart-lock capability branch in place. */
export function applyVisionCapabilities(input: {
  deviceRecords: RawHomeEntityRecord[];
  icon: ApplianceIconKind;
  telemetry: TelemetryMetric[];
  capabilities: ApplianceCapabilities;
  isActive: boolean;
  statusBadge: string;
  conciseSubtitle: string;
  online: boolean;
  source: HomeSourceId;
  model: string;
  rawDeviceName: string;
  primary?: RawHomeEntityRecord;
  lang: HomeLang;
}): VisionStatus {
  const { deviceRecords, icon, telemetry, capabilities, online, source, model, rawDeviceName, primary, lang } = input;
  let { isActive, statusBadge, conciseSubtitle } = input;
  const label = (zh: string, en: string) => text(lang, zh, en);

  if (icon === "camera") {
    const cameraEntity = deviceRecords.find((r) => r.domain === "camera");
    const startBtn = deviceRecords.find(
      (r) => r.domain === "button" && /开启.*(p2p|hls|流)|start.*stream/i.test(entityLabelText(r)),
    );
    const stopBtn = deviceRecords.find(
      (r) => r.domain === "button" && /停止.*(p2p|hls|流)|stop.*stream/i.test(entityLabelText(r)),
    );
    const restartBtn = deviceRecords.find(
      (r) => r.domain === "button" && /重启|restart/i.test(entityLabelText(r)),
    );
    const toggles = deviceRecords
      .filter(
        (r) =>
          r.domain === "switch" &&
          r.entity_id !== capabilities.power?.entityId &&
          r.supported_features.includes("turn_on") &&
          /休眠|遮蔽|移动侦测|追踪|巡航|水印|宽动态|全彩|夜视|静音|watermark|motion[_-\s]*detection|motion[_-\s]*tracking|cruise|wdr|glimmer[_-\s]*full[_-\s]*color|mute/i.test(
            entityLabelText(r),
          ),
      )
      .slice(0, 8)
      .map((r) => ({
        id: r.entity_id,
        label: translateSwitchLabel(r, lang),
        entityId: r.entity_id,
        domain: "switch",
        isOn: r.snapshot?.state !== "off",
        controllable: r.supported_features.includes("turn_on"),
      }));

    // Camera mode selectors (Night vision, Recording mode, Sensitivity, Flip, Cruise)
    const modeSelectors: NonNullable<ApplianceCapabilities["visionStream"]>["modeSelectors"] = [];
    for (const selectRec of deviceRecords) {
      if (selectRec.domain !== "select") continue;
      const labelText = entityLabelText(selectRec);
      const rawOpts = Array.isArray(selectRec.snapshot?.attributes?.options)
        ? (selectRec.snapshot?.attributes?.options as string[])
        : [];
      const cur = stringState(selectRec) ?? rawOpts[0] ?? label("自动", "Auto");
      if (/夜视|night[_-\s]*shot/i.test(labelText)) {
        const opts = rawOpts.length > 0 ? rawOpts : [label("自动", "Auto"), label("始终开启", "Always on"), label("关闭", "Off")];
        modeSelectors.push({
          id: selectRec.entity_id,
          label: label("夜视模式", "Night vision"),
          capability: {
            entityId: selectRec.entity_id,
            domain: "select",
            service: "select_option",
            parameterKey: "option",
            currentMode: cur,
            currentLabel: translateOptionLabel(cur, "camera", lang),
            options: opts.map((o) => ({
              value: String(o),
              label: translateOptionLabel(String(o), "camera", lang),
            })),
            controllable: selectRec.supported_features.includes("select_option"),
          },
        });
      } else if (/灵敏度|sensitivity/i.test(labelText)) {
        const opts = rawOpts.length > 0 ? rawOpts : [label("高", "High"), label("中", "Medium"), label("低", "Low")];
        modeSelectors.push({
          id: selectRec.entity_id,
          label: label("侦测灵敏度", "Detection sensitivity"),
          capability: {
            entityId: selectRec.entity_id,
            domain: "select",
            service: "select_option",
            parameterKey: "option",
            currentMode: cur,
            currentLabel: translateOptionLabel(cur, "camera", lang),
            options: opts.map((o) => ({
              value: String(o),
              label: translateOptionLabel(String(o), "camera", lang),
            })),
            controllable: selectRec.supported_features.includes("select_option"),
          },
        });
      } else if (/录制模式|存储模式|recording[_-\s]*mode/i.test(labelText)) {
        const opts = rawOpts.length > 0 ? rawOpts : [label("移动录制", "Motion recording"), label("全天录制", "All-day recording"), label("不录制", "No recording")];
        modeSelectors.push({
          id: selectRec.entity_id,
          label: label("录制模式", "Recording mode"),
          capability: {
            entityId: selectRec.entity_id,
            domain: "select",
            service: "select_option",
            parameterKey: "option",
            currentMode: cur,
            currentLabel: translateOptionLabel(cur, "camera", lang),
            options: opts.map((o) => ({
              value: String(o),
              label: translateOptionLabel(String(o), "camera", lang),
            })),
            controllable: selectRec.supported_features.includes("select_option"),
          },
        });
      } else if (/image[_-\s]*rollover|画面翻转|画面旋转/i.test(labelText) && rawOpts.length > 0) {
        modeSelectors.push({
          id: selectRec.entity_id,
          label: label("画面翻转", "Image rotation"),
          capability: {
            entityId: selectRec.entity_id,
            domain: "select",
            service: "select_option",
            parameterKey: "option",
            currentMode: cur,
            currentLabel: translateOptionLabel(cur, "image_rollover", lang),
            options: rawOpts.map((o) => ({
              value: String(o),
              label: translateOptionLabel(String(o), "image_rollover", lang),
            })),
            controllable: selectRec.supported_features.includes("select_option"),
          },
        });
      } else if (/cruise[_-\s]*mode|巡航模式/i.test(labelText) && rawOpts.length > 0) {
        modeSelectors.push({
          id: selectRec.entity_id,
          label: label("巡航模式", "Cruise mode"),
          capability: {
            entityId: selectRec.entity_id,
            domain: "select",
            service: "select_option",
            parameterKey: "option",
            currentMode: cur,
            currentLabel: translateOptionLabel(cur, "camera", lang),
            options: rawOpts.map((o) => ({
              value: String(o),
              label: translateOptionLabel(String(o), "camera", lang),
            })),
            controllable: selectRec.supported_features.includes("select_option"),
          },
        });
      }
    }

    // SD card storage info (convert KB >= 1048576 or MB < 1048576 to GB accurately)
    const sdStatusRec = deviceRecords.find(
      (r) => r.domain === "sensor" && /sdcard_status|memory.card.*status|存储卡.*状态/i.test(entityLabelText(r)),
    );
    const totalSpaceRec = deviceRecords.find(
      (r) => r.domain === "sensor" && /storage_total_space|total.space|总存储空间/i.test(entityLabelText(r)),
    );
    const usedSpaceRec = deviceRecords.find(
      (r) => r.domain === "sensor" && /storage_used_space|used.space|已用存储空间/i.test(entityLabelText(r)),
    );
    const totalRaw = totalSpaceRec ? numericState(totalSpaceRec) : undefined;
    const usedRaw = usedSpaceRec ? numericState(usedSpaceRec) : undefined;
    const sharedUnitStr = `${totalSpaceRec?.snapshot?.attributes?.unit_of_measurement ?? ""} ${usedSpaceRec?.snapshot?.attributes?.unit_of_measurement ?? ""}`;
    const sharedDivisor = /gb/i.test(sharedUnitStr)
      ? 1
      : /kb/i.test(sharedUnitStr) || (totalRaw ?? usedRaw ?? 0) >= 1024 * 1024
        ? 1024 * 1024
        : 1024;
    const toGb = (val: number, rec?: RawHomeEntityRecord): number => {
      const explicitUnit = String(rec?.snapshot?.attributes?.unit_of_measurement ?? "");
      if (/gb/i.test(explicitUnit)) return Math.round(val * 10) / 10;
      if (/mb/i.test(explicitUnit)) return Math.round((val / 1024) * 10) / 10;
      if (/kb/i.test(explicitUnit)) return Math.round((val / (1024 * 1024)) * 10) / 10;
      return Math.round((val / sharedDivisor) * 10) / 10;
    };
    const storageUsedPercent =
      totalRaw && totalRaw > 0 && usedRaw !== undefined
        ? Math.max(0, Math.min(100, Math.round((usedRaw / totalRaw) * 100)))
        : undefined;
    const rawSdStatus = stringState(sdStatusRec);
    const sdStatus =
      !rawSdStatus
        ? undefined
        : /^(normal|sd-nomal|sd-normal|0)$/i.test(rawSdStatus)
          ? label("存储正常", "Storage OK")
          : /^(not exist|sd-no-inset|no card|1)$/i.test(rawSdStatus)
            ? label("未插存储卡", "No SD card")
            : /^full$/i.test(rawSdStatus)
              ? label("存储已满", "Storage full")
              : /^broken$/i.test(rawSdStatus)
                ? label("存储卡异常", "SD card error")
                : translateOptionLabel(rawSdStatus, "camera", lang);
    const storageStatusText =
      totalRaw && totalRaw > 0 && usedRaw !== undefined
        ? text(
            lang,
            `${sdStatus ?? "存储正常"} · 已用 ${toGb(usedRaw, usedSpaceRec).toFixed(1)} GB / ${toGb(totalRaw, totalSpaceRec).toFixed(1)} GB`,
            `${sdStatus ?? "Storage OK"} · Used ${toGb(usedRaw, usedSpaceRec).toFixed(1)} GB / ${toGb(totalRaw, totalSpaceRec).toFixed(1)} GB`,
          )
        : sdStatus;

    const motionEvent = deviceRecords.find(
      (r) => (r.domain === "event" || r.domain === "binary_sensor") && /移动|有人|变化/i.test(entityLabelText(r)),
    );
    const hasRealVideoStream = Boolean(
      cameraEntity?.snapshot?.attributes?.stream_source ||
        cameraEntity?.snapshot?.attributes?.entity_picture ||
        cameraEntity?.snapshot?.attributes?.frontend_stream_type,
    );
    const rawResolution = cameraEntity?.snapshot?.attributes?.resolution;
    const resolutionBadge =
      typeof rawResolution === "string" && rawResolution.trim() ? rawResolution.trim() : undefined;

    const lastMotionText = motionEvent?.snapshot?.last_changed
      ? label("移动侦测守护中", "Motion detection active")
      : storageStatusText ?? label("暂未接入实时视频流", "No live stream connected");
    isActive = online && (capabilities.power?.isOn ?? true);
    statusBadge = online
      ? isActive
        ? label("监控在线", "Monitoring")
        : label("已休眠", "Asleep")
      : label("离线", "Offline");
    conciseSubtitle = isActive ? lastMotionText : label("镜头物理遮蔽中", "Lens covered");

    const ptzActions: ApplianceActionTrigger[] = [];
    if (startBtn && source !== "direct_miot") {
      ptzActions.push({
        id: startBtn.entity_id,
        label: label("连接实时流", "Connect live stream"),
        entityId: startBtn.entity_id,
        domain: "button",
        service: "press",
        tone: "primary",
        iconKey: "play",
      });
    }
    if (restartBtn && restartBtn.supported_features.includes("press")) {
      ptzActions.push({
        id: restartBtn.entity_id,
        label: label("重启摄像机", "Restart camera"),
        entityId: restartBtn.entity_id,
        domain: "button",
        service: "press",
        iconKey: "refresh",
      });
    }

    const hasPtzMarkers = deviceRecords.some((r) =>
      /ptz|cruise|fav_area|motion_tracking|巡航|移动追踪|人形追踪|云台/i.test(entityLabelText(r)),
    );
    const supportsPtz =
      hasPtzMarkers ||
      /039a01|029a02|046c04|c200|c300|c301|c400|c500|c700|ptz|云台/i.test(`${model} ${rawDeviceName}`);

    capabilities.visionStream = {
      streamActive: Boolean(isActive && hasRealVideoStream),
      statusText: !online
        ? label("设备离线", "Device offline")
        : !isActive
          ? label("摄像机已休眠", "Camera asleep")
          : hasRealVideoStream
            ? label("实时画面流就绪", "Live stream ready")
            : label("暂未接入实时视频流", "No live stream connected"),
      ...(resolutionBadge ? { resolutionBadge } : {}),
      supportsPtz,
      lastMotionText,
      storageStatusText,
      storageUsedPercent,
      streamEntityId: startBtn?.entity_id ?? primary?.entity_id,
      stopEntityId: stopBtn?.entity_id,
      ptzActions,
      featureToggles: toggles,
      ...(modeSelectors.length > 0 ? { modeSelectors } : {}),
    };
  } else {
    const batteryMetric = telemetry.find((m) => m.key === "battery");
    isActive = online;
    statusBadge = icon === "lock" ? label("已上锁", "Locked") : label("在线", "Online");
    conciseSubtitle = batteryMetric
      ? text(lang, `电量 ${batteryMetric.value}`, `Battery ${batteryMetric.value}`)
      : label("只读安防监测", "Read-only security monitor");
    capabilities.securityEvents = {
      readOnly: true,
      lockState: icon === "lock" ? label("已上锁", "Locked") : undefined,
      batteryPercent: batteryMetric?.numericValue,
      events: [
        {
          time: label("实时", "Live"),
          label: icon === "lock"
            ? label("门锁安全监测中", "Lock security monitoring")
            : label("门铃移动监测中", "Doorbell motion monitoring"),
        },
      ],
    };
  }
  return { isActive, statusBadge, conciseSubtitle };
}
