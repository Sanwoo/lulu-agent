import type { HomeAppliance, HomeDashboardModel } from "@lulu/home-devices";
import type { AppLocale } from "../../shared/i18n/messages.js";

type PowerCommand = { entity_id: string; domain: string; service: string };
type PowerUpdate = { isOn: boolean };

function text(language: AppLocale, zh: string, en: string): string {
  return language === "zh-CN" ? zh : en;
}

function projectAppliance(appliance: HomeAppliance, updates: Map<string, PowerUpdate>, language: AppLocale): HomeAppliance {
  const caps = appliance.capabilities;
  const powerUpdate = caps.power && updates.get(caps.power.entityId);
  const channelUpdate = caps.multiGang?.channels.some((channel) => updates.has(channel.entityId));
  const auxiliaryUpdate = caps.auxiliaryToggles?.some((toggle) => updates.has(toggle.entityId));
  if (!powerUpdate && !channelUpdate && !auxiliaryUpdate) return appliance;

  const capabilities = { ...caps };
  let { isActive, statusBadge, conciseSubtitle } = appliance;
  if (powerUpdate && caps.power) {
    capabilities.power = { ...caps.power, isOn: powerUpdate.isOn };
    isActive = powerUpdate.isOn;
    statusBadge = isActive ? text(language, "已开启", "Enabled") : text(language, "已关闭", "Off");
    if (appliance.icon === "light" || appliance.icon === "desk_lamp") {
      conciseSubtitle = !isActive ? text(language, "已关闭", "Off") : caps.dimmer?.brightnessPercent !== undefined
        ? text(language, `亮度 ${caps.dimmer.brightnessPercent}%`, `Brightness ${caps.dimmer.brightnessPercent}%`)
        : text(language, "照明开启", "Lights on");
    } else if (appliance.icon === "plug") {
      const watts = caps.telemetry.find((metric) => metric.key === "power");
      conciseSubtitle = watts
        ? `${isActive ? text(language, "供电中", "Power on") : text(language, "待机", "Standby")} · ${watts.value}`
        : isActive ? text(language, "供电中", "Power on") : text(language, "已关闭", "Off");
    } else if (!isActive) {
      conciseSubtitle = text(language, "已关闭", "Off");
    } else if (conciseSubtitle === appliance.statusBadge || conciseSubtitle === text(language, "已关闭", "Off")) {
      conciseSubtitle = appliance.archetype === "climate" ? text(language, "运行中", "Running") : statusBadge;
    }
  }
  if (channelUpdate && caps.multiGang) {
    const channels = caps.multiGang.channels.map((channel) => {
      const update = updates.get(channel.entityId);
      return update ? { ...channel, isOn: update.isOn } : channel;
    });
    capabilities.multiGang = { channels };
    const count = channels.filter((channel) => channel.isOn).length;
    isActive = count > 0;
    statusBadge = `${count}/${channels.length} ${text(language, "开启", "on")}`;
    conciseSubtitle = count > 0 ? text(language, `已开 ${count} 路`, `${count} on`) : text(language, "全部关闭", "All off");
  }
  if (auxiliaryUpdate) {
    capabilities.auxiliaryToggles = caps.auxiliaryToggles!.map((toggle) => {
      const update = updates.get(toggle.entityId);
      return update ? { ...toggle, isOn: update.isOn } : toggle;
    });
  }
  if (caps.controls) {
    capabilities.controls = caps.controls.map((ctrl) => {
      if (ctrl.kind !== "toggle") return ctrl;
      const update = updates.get(ctrl.entityId);
      return update ? { ...ctrl, isOn: update.isOn } : ctrl;
    });
  }
  return { ...appliance, capabilities, isActive, statusBadge, conciseSubtitle };
}

function projectDashboard(dashboard: HomeDashboardModel, updates: Map<string, PowerUpdate>, language: AppLocale): HomeDashboardModel {
  if (updates.size === 0) return dashboard;
  const rooms = dashboard.rooms.map((room) => {
    const appliances = room.appliances.map((appliance) => projectAppliance(appliance, updates, language));
    const activeCount = appliances.filter((appliance) => appliance.isActive).length;
    const roomPowerEntities = { turnOnIds: [] as string[], turnOffIds: [] as string[] };
    for (const appliance of appliances) {
      if (appliance.archetype !== "lighting_power") continue;
      const switches = appliance.capabilities.multiGang?.channels ?? [appliance.capabilities.power];
      for (const power of switches) {
        if (power?.controllable) roomPowerEntities[power.isOn ? "turnOffIds" : "turnOnIds"].push(power.entityId);
      }
    }
    const temperature = room.environment.find((metric) => metric.key === "temperature");
    return { ...room, appliances, activeCount, roomPowerEntities,
      navSummary: [temperature?.value, `${activeCount}/${appliances.length} ${text(language, "开启", "on")}`].filter(Boolean).join(" · ") };
  });
  const allAppliances = rooms.flatMap((room) => room.appliances);
  return { ...dashboard, rooms, allAppliances,
    activeAppliances: allAppliances.filter((appliance) => appliance.isActive).length };
}

/** Owns the readback snapshot and temporary power intents shared by cards and details. */
export class HomePowerState {
  // pending 只是短期 UI 意图，不写回 dashboard；执行失败或刷新后可整体撤销。
  private pending = new Map<string, PowerUpdate>();
  private connectionId: string | null = null;

  constructor(
    private dashboard: HomeDashboardModel,
    private publish: (dashboard: HomeDashboardModel) => void,
    private language: AppLocale = "zh-CN",
  ) {}

  replaceDashboard(dashboard: HomeDashboardModel, connectionId: string | null, language = this.language): void {
    // 换连接时清空旧意图，避免把上一账号的乐观开关状态画到新账号设备上。
    if (this.connectionId !== connectionId) this.pending.clear();
    this.connectionId = connectionId;
    this.language = language;
    this.dashboard = dashboard;
    this.emit();
  }

  private emit(): void {
    this.publish(projectDashboard(this.dashboard, this.pending, this.language));
  }

  async control<T extends { receipt: { status: string } }>(
    command: PowerCommand,
    execute: () => Promise<T>,
    refresh: () => Promise<boolean>,
  ): Promise<T> {
    const connectionId = this.connectionId;
    const isPowerCommand = command.service === "turn_on" || command.service === "turn_off";
    const controllable = this.dashboard.allAppliances.some((appliance) => {
      const caps = appliance.capabilities;
      return [caps.power, ...(caps.multiGang?.channels ?? []), ...(caps.auxiliaryToggles ?? [])]
        .some((power) => power?.entityId === command.entity_id && power.domain === command.domain && power.controllable);
    });
    const update = isPowerCommand && controllable ? { isOn: command.service === "turn_on" } : undefined;
    if (update) {
      this.pending.set(command.entity_id, update);
      this.emit();
    }
    const clear = () => {
      if (update && this.pending.get(command.entity_id) === update) {
        this.pending.delete(command.entity_id);
        this.emit();
      }
    };
    let verified = false;
    let refreshed = false;
    try {
      const result = await execute();
      // 操作期间连接已切换时不再刷新或回写，结果归属旧连接。
      if (connectionId !== this.connectionId) return result;
      verified = result.receipt.status === "verified";
      if (!verified) clear();
      refreshed = await refresh();
      return result;
    } finally {
      // Keep verified readback when an older poll finished but the subsequent fresh read failed.
      if (verified && !refreshed && update && connectionId === this.connectionId) {
        this.dashboard = projectDashboard(this.dashboard, new Map([[command.entity_id, update]]), this.language);
        this.emit();
      }
      clear();
    }
  }
}
