import { createHash, randomUUID } from "node:crypto";
import type {
  HomeAssistantGateway,
  DirectMiotTransportAdapter,
  HaTransportAdapter,
  MiotCryptoProvider,
} from "@lulu/home-assistant";
import { MIOT_REGIONS, type MiotRegion } from "@lulu/contracts";
import type { HomeEntityDefinition, HomeStateSnapshot } from "@lulu/contracts";
import type { HomeLayoutPreferences, HomeSourceId, RawHomeEntityRecord } from "@lulu/home-devices";
import { HOME_MODES, type HomeMode } from "../../shared/protocol/home.js";

/** 持久化配置与连接宿主结构。 */
export interface SavedHome {
  version: 1;
  config: {
    mode: HomeMode;
    haUrl: string;
    region: MiotRegion;
    callbackId: string;
    enabledSources?: Partial<Record<HomeSourceId, boolean>>;
    layout?: HomeLayoutPreferences;
  };
  credentials: Record<string, string>;
}
export function validateSaved(saved: SavedHome): void {
  // 持久化配置来自加密信封但仍按不可信数据处理；HA 地址在这里统一规范化。
  if (
    saved.version !== 1 || !saved.config ||
    !modes.includes(saved.config.mode) || !regions.includes(saved.config.region) ||
    typeof saved.config.haUrl !== "string" ||
    !/^[a-f0-9-]{36}$/i.test(saved.config.callbackId) ||
    !saved.credentials || typeof saved.credentials !== "object" ||
    Array.isArray(saved.credentials) ||
    Object.entries(saved.credentials).some(([key, value]) => !key || typeof value !== "string")
  ) throw new Error("home_configuration_unavailable");
  if (saved.config.haUrl) saved.config.haUrl = httpsAddress(saved.config.haUrl);
}
export interface ConnectionOwner {
  generation: number;
  id: string;
  gateway: HomeAssistantGateway;
  uiGateway: HomeAssistantGateway;
  directMiot?: DirectMiotTransportAdapter;
  dashboardEntities: Array<
    HomeEntityDefinition & {
      source: HomeSourceId;
      device_model?: string;
      original_name?: string;
    }
  >;
  lastKnownSnapshots: Map<string, HomeStateSnapshot>;
  transport: HaTransportAdapter;
}
export interface CachedHomeDashboard {
  scope: string;
  records: RawHomeEntityRecord[];
  cameraDeviceIds: string[];
}
export const dashboardCacheKey = "dashboard-v1";
export const modes: HomeMode[] = [...HOME_MODES];
export const regions: MiotRegion[] = [...MIOT_REGIONS];
export const defaultCrypto: MiotCryptoProvider = {
  randomUUID,
  async sha1(value) {
    return createHash("sha1").update(value).digest("hex");
  },
};
export function httpsAddress(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("home_https_url_required");
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.href.length > 2048
  )
    throw new Error("home_https_url_required");
  return url.href.replace(/\/$/, "");
}
export function credentialKey(url: string) {
  return `ha:${url}`;
}
export function copy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
export function resolveEnabledSources(config: SavedHome["config"]): Record<HomeSourceId, boolean> {
  if (config.enabledSources) {
    return {
      direct_miot: Boolean(config.enabledSources.direct_miot),
      external_ha: Boolean(config.enabledSources.external_ha),
      simulation: Boolean(config.enabledSources.simulation),
    };
  }
  return {
    direct_miot: config.mode === "direct_miot",
    external_ha: config.mode === "external_ha",
    simulation: config.mode === "simulation",
  };
}

/** Foreground-only home owner. Secrets are held in the native encrypted `home`
 * slot, never in NodeCompat files or public state. No commands are retried. */
