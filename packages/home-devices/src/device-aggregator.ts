import { getRoomSortWeight } from "./room-normalizer.js";
import type {
  ApplianceIconKind,
  HomeAppliance,
  HomeDashboardModel,
  HomeLayoutPreferences,
  HomeRoomSection,
  HomeSourceId,
  RawHomeEntityRecord,
  RoomEnvironmentMetric,
} from "./types.js";
import { buildApplianceModel } from "./dashboard/appliance-model.js";
import { text } from "./dashboard/text.js";

export function buildHomeDashboardModel(
  records: RawHomeEntityRecord[],
  layoutPrefs?: HomeLayoutPreferences,
  lang: "zh-CN" | "en-US" = "zh-CN",
): HomeDashboardModel {
  const groups = new Map<string, RawHomeEntityRecord[]>();

  for (const record of records) {
    const source: HomeSourceId = record.source ?? "external_ha";
    const deviceKey = record.device_id?.trim() || record.device_name?.trim() || record.entity_id;
    // 来源参与分组键：同一设备经 HA 与直连 MIoT 暴露时保留两条来源记录，不能混用状态快照。
    const compositeKey = `${source}:${deviceKey}`;
    const list = groups.get(compositeKey) ?? [];
    list.push({ ...record, source });
    groups.set(compositeKey, list);
  }

  let detectedHomeName = lang === "en-US" ? "My Home" : "我的家";
  const appliances: HomeAppliance[] = [];

  for (const [groupId, deviceRecords] of groups.entries()) {
    const built = buildApplianceModel({ groupId, deviceRecords, lang, layoutPrefs });
    if (!built) continue;
    if (built.homeName) detectedHomeName = built.homeName;
    appliances.push(built.appliance);
  }

  // Group appliances by room
  const roomMap = new Map<string, HomeAppliance[]>();
  for (const app of appliances) {
    const list = roomMap.get(app.room) ?? [];
    list.push(app);
    roomMap.set(app.room, list);
  }

  const rooms: HomeRoomSection[] = [];
  for (const [roomName, roomAppliances] of roomMap.entries()) {
    roomAppliances.sort((a, b) => {
      if (a.order !== b.order) return a.order - b.order;
      return a.name.localeCompare(b.name, "zh-CN") || a.id.localeCompare(b.id);
    });

    // Aggregate room-level environment metrics
    const envMetrics: RoomEnvironmentMetric[] = [];
    const addRoomEnv = (
      key: RoomEnvironmentMetric["key"],
      label: string,
      value: string,
      numericValue?: number,
      badge?: string,
      sourceDeviceId?: string,
    ) => {
      // 每种环境指标只保留首个高优先级来源，防止同房间多台设备重复展示不同读数。
      if (envMetrics.some((e) => e.key === key)) return;
      envMetrics.push({
        key,
        label,
        value,
        numericValue,
        ...(badge ? { badge } : {}),
        ...(sourceDeviceId ? { sourceDeviceId } : {}),
      });
    };

    // 传感器优先于执行器：空调/风扇的设定值不能覆盖同房间温湿度传感器的真实读数。
    const envPriorityRank = (iconKind: ApplianceIconKind): number => {
      if (iconKind === "sensor") return 1;
      if (iconKind === "purifier") return 2;
      if (iconKind === "ac") return 3;
      if (iconKind === "dehumidifier") return 4;
      if (iconKind === "fan") return 5;
      return 10;
    };
    const envOrderedAppliances = [...roomAppliances].sort((a, b) => {
      const rankDiff = envPriorityRank(a.icon) - envPriorityRank(b.icon);
      if (rankDiff !== 0) return rankDiff;
      return a.id.localeCompare(b.id);
    });

    let totalPowerWatts = 0;
    for (const app of envOrderedAppliances) {
      const canProvideRoomTemp =
        app.icon === "sensor" ||
        app.icon === "ac" ||
        app.icon === "purifier" ||
        app.icon === "dehumidifier" ||
        app.icon === "fan";
      for (const m of app.capabilities.telemetry) {
        if (
          m.key === "temperature" &&
          canProvideRoomTemp &&
          m.numericValue !== undefined &&
          m.numericValue > -10 &&
          m.numericValue < 45
        ) {
          addRoomEnv("temperature", text(lang, "温度", "Temperature"), m.value, m.numericValue, undefined, m.sourceDeviceId);
        } else if (m.key === "humidity" && m.numericValue !== undefined && m.numericValue > 0) {
          addRoomEnv("humidity", text(lang, "湿度", "Humidity"), m.value, m.numericValue, undefined, m.sourceDeviceId);
        } else if (m.key === "co2" && m.numericValue !== undefined) {
          addRoomEnv("co2", "CO₂", m.value, m.numericValue, undefined, m.sourceDeviceId);
        } else if (m.key === "pm25" && m.numericValue !== undefined) {
          addRoomEnv("pm25", "PM2.5", m.value, m.numericValue, m.badge, m.sourceDeviceId);
        } else if (m.key === "occupancy" && m.numericValue === 1) {
          addRoomEnv("occupancy", text(lang, "状态", "Status"), text(lang, "有人", "Occupied"));
        } else if (m.key === "power" && m.numericValue !== undefined) {
          totalPowerWatts += m.numericValue;
        }
      }
      if (
        app.capabilities.thermostat?.currentTemp !== undefined &&
        app.capabilities.thermostat.currentTemp > -10 &&
        app.capabilities.thermostat.currentTemp < 45
      ) {
        addRoomEnv(
          "temperature",
          text(lang, "温度", "Temperature"),
          `${app.capabilities.thermostat.currentTemp}°C`,
          app.capabilities.thermostat.currentTemp,
          undefined,
          app.id,
        );
      }
    }
    if (totalPowerWatts > 0) {
      addRoomEnv("power", text(lang, "功率", "Power"), `${Math.round(totalPowerWatts)}W`, totalPowerWatts);
    }

    // Room-level batch power entities (lights, desk lamps, plugs, and multi-gang switches)
    const turnOnIds: string[] = [];
    const turnOffIds: string[] = [];
    for (const app of roomAppliances) {
      if (app.archetype === "lighting_power") {
        if (app.capabilities.multiGang) {
          for (const ch of app.capabilities.multiGang.channels) {
            if (!ch.controllable) continue;
            if (ch.isOn) turnOffIds.push(ch.entityId);
            else turnOnIds.push(ch.entityId);
          }
        } else if (app.capabilities.power?.controllable) {
          if (app.capabilities.power.isOn) turnOffIds.push(app.capabilities.power.entityId);
          else turnOnIds.push(app.capabilities.power.entityId);
        }
      }
    }

    const activeCount = roomAppliances.filter((a) => a.isActive).length;
    const tempEnv = envMetrics.find((e) => e.key === "temperature");
    const navSummary = [
      tempEnv?.value,
      text(lang, `${activeCount}/${roomAppliances.length} 开启`, `${activeCount}/${roomAppliances.length} on`),
    ]
      .filter(Boolean)
      .join(" · ");

    rooms.push({
      id: roomName,
      name: roomName,
      totalCount: roomAppliances.length,
      activeCount,
      navSummary,
      environment: envMetrics,
      appliances: roomAppliances,
      roomPowerEntities: { turnOnIds, turnOffIds },
    });
  }

  rooms.sort((a, b) => {
    // 房间先按固定生活动线权重排序；同权重按设备数降序，让常用且设备多的房间更靠前。
    const wa = getRoomSortWeight(a.name);
    const wb = getRoomSortWeight(b.name);
    if (wa !== wb) return wa - wb;
    return b.totalCount - a.totalCount;
  });

  const allAppliances = rooms.flatMap((r) => r.appliances);
  return {
    homeName: detectedHomeName,
    totalAppliances: allAppliances.length,
    activeAppliances: allAppliances.filter((a) => a.isActive).length,
    rooms,
    allAppliances,
  };
}
