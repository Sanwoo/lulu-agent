import type { AppLocale } from "../../shared/i18n/messages.js";
import { createHash, randomUUID } from "node:crypto";
import type {
  HomeControlCommand,
  HomeEntityDefinition,
  HomeStateSnapshot,
  JsonObject,
} from "@lulu/contracts";
import {
  defineHaEntity,
  miotCameraError,
  DirectMiotTransportAdapter,
  listHomeDevices,
  rankDocuments,
  searchHomeEntities,
  HomeAssistantGateway,
  homeControlInstruction,
  HomeAssistantRestTransport,
  InMemoryHaTransportAdapter,
  MiotHttpClient,
  MIOT_CLIENT_ID,
  MiotOAuthClient,
  MiotSpecResolver,
  readHomeRegistry,
  transportErrorDetails,
  upgradeMiotEntityId,
  type CredentialStore,
  type HaTransportAdapter,
  type HomeEntityMetadata,
  type HomeRegistryOptions,
  type HomeRegistrySocket,
  type MiotAuthSession,
  type MiotCallbackResult,
  type MiotCryptoProvider,
  type MiotRegion,
} from "@lulu/home-assistant";
import {
  HOME_SOURCE_IDS,
  applianceControlCommand,
  buildHomeDashboardModel,
  createEmptyLayoutPreferences,
  createRichSimulationCatalog,
  moveApplianceToIndexInList,
  swapApplianceOrderInList,
  updateApplianceOrder,
  updateApplianceSpan,
  type ApplianceControlCommand,
  type HomeDashboardModel,
  type HomeLayoutPreferences,
  type HomeSourceId,
  type RawHomeEntityRecord,
  type TileSpan,
} from "@lulu/home-devices";
import type { NativeCamera } from "../capabilities/camera.js";
import type { HomeCache } from "./cache.js";
import {
  type CachedHomeDashboard,
  type ConnectionOwner,
  type SavedHome,
  copy,
  credentialKey,
  dashboardCacheKey,
  defaultCrypto,
  httpsAddress,
  modes,
  regions,
  resolveEnabledSources,
  validateSaved,
} from "./runtime-config.js";
import {
  type HomeCapability,
  type HomeCapabilityDevice,
  type HomeCapabilityListResult,
  cameraCaptureError,
  coerceControlValue,
  homeTargetError,
  projectCapability,
} from "./runtime-projection.js";
import type {
  HomeConfiguration,
  HomeConnection,
  HomeControlResult,
  HomeMode,
  HomeSettings,
  HomeSourceStatus,
} from "../../shared/protocol/home.js";
import { createBareStageError } from "../../shared/stage-error.js";

export type {
  HomeCapabilityDevice,
} from "./runtime-projection.js";
export type {
  HomeConfiguration,
  HomeConnection,
  HomeControlResult,
  HomeMode,
  HomeSettings,
  HomeSourceStatus,
} from "../../shared/protocol/home.js";

export interface HomeVault {
  get(key: string): string;
  set(key: string, value: string): void;
  remove(key: string): void;
}
export interface HomeAction {
  requestId: string;
  connectionId: string;
  signal?: AbortSignal;
}
/** One appliance capability projected for the Pi and realtime voice tools. */
export class HomeRuntime {
  private saved: SavedHome;
  private dashboardSnapshot?: CachedHomeDashboard;
  private generation = 0;
  private closed = false;
  private owner?: ConnectionOwner;
  private connecting?: Promise<HomeConnection>;
  private oauth?: MiotOAuthClient;
  private lastError: string | null = null;
  private connectionError?: JsonObject;
  private sourceStatuses: Record<HomeSourceId, HomeSourceStatus> = {
    direct_miot: { enabled: false, configured: false, healthy: false, entityCount: 0, error: null },
    external_ha: { enabled: false, configured: false, healthy: false, entityCount: 0, error: null },
    simulation: { enabled: false, configured: true, healthy: false, entityCount: 0, error: null },
  };
  private controllers = new Set<AbortController>();
  private sockets = new Set<HomeRegistrySocket>();
  private actions = new Set<string>();
  private commandQueue: Promise<unknown> = Promise.resolve();
  private cameraGeneration = 0;
  private cameraSession?: string;
  private camera?: NativeCamera;
  private cameraQueue: Promise<unknown> = Promise.resolve();
  private readonly sessionId: string;
  private readonly crypto: MiotCryptoProvider;

  constructor(
    private readonly options: {
      vault: HomeVault;
      cache?: HomeCache;
      fetch?: typeof fetch;
      crypto?: MiotCryptoProvider;
      registry?: (
        url: string,
        token: string,
        integration: string,
        options: HomeRegistryOptions,
      ) => Promise<Map<string, HomeEntityMetadata>>;
      createWebSocket?: (url: string) => HomeRegistrySocket;
    },
  ) {
    this.crypto = options.crypto ?? defaultCrypto;
    this.sessionId = this.crypto.randomUUID();
    try {
      const raw = options.vault.get("home");
      const saved: SavedHome = raw
        ? JSON.parse(raw)
        : {
            version: 1,
            config: {
              mode: "disabled",
              haUrl: "",
              region: "cn",
              callbackId: this.crypto.randomUUID(),
            },
            credentials: {},
          };
      validateSaved(saved);
      this.saved = saved;
    } catch {
      throw new Error("home_configuration_unavailable");
    }
    try {
      const snapshot = JSON.parse(options.cache?.get(dashboardCacheKey) ?? "null") as CachedHomeDashboard | null;
      if (snapshot?.scope === this.cacheScope()) {
        this.dashboardSnapshot = {
          ...snapshot,
          records: snapshot.records.map(record => {
            if (record.source !== "direct_miot" || !record.device_id) return record;
            const entity_id = upgradeMiotEntityId(record.entity_id, record.device_id);
            if (entity_id === record.entity_id) return record;
            return {
              ...record,
              entity_id,
              ...(record.snapshot ? { snapshot: { ...record.snapshot, entity_id } } : {}),
            };
          }),
        };
      }
    } catch { /* A missing cache does not prevent a fresh connection. */ }
  }

  private miotCredentialKey(region = this.saved.config.region): string {
    return `lulu.miot.${region}.${MIOT_CLIENT_ID}.${encodeURIComponent(`http://homeassistant.local:8123/api/webhook/${this.saved.config.callbackId}`)}`;
  }
  private hasMiotCredential(region = this.saved.config.region): boolean {
    return Boolean(this.saved.credentials[this.miotCredentialKey(region)]);
  }
  private cacheScope(): string {
    const { haUrl, region } = this.saved.config;
    const enabled = resolveEnabledSources(this.saved.config);
    let miotDeviceId: string | undefined;
    const credential = this.saved.credentials[this.miotCredentialKey()];
    if (enabled.direct_miot && credential) {
      try { miotDeviceId = JSON.parse(credential).deviceId; } catch { /* Invalid credentials are handled by login. */ }
    }
    // 缓存作用域包含账号身份而不是仅 URL，切换账号后不会把旧设备卡当作新账号数据。
    return createHash("sha256").update(JSON.stringify({
      enabled,
      ha: enabled.external_ha ? [haUrl, this.saved.credentials[credentialKey(haUrl)]] : null,
      miot: enabled.direct_miot ? [region, miotDeviceId] : null,
    })).digest("hex");
  }
  private cachedStates(): Map<string, HomeStateSnapshot> {
    return new Map(this.dashboardSnapshot?.records.flatMap((record) =>
      record.snapshot ? [[record.entity_id, record.snapshot] as const] : []) ?? []);
  }
  cachedDashboard(lang: AppLocale = "zh-CN"): HomeDashboardModel | null {
    this.assertOpen();
    const snapshot = this.dashboardSnapshot;
    return snapshot ? this.buildDashboard(snapshot.records, snapshot.cameraDeviceIds, lang) : null;
  }

  configuration(): HomeConfiguration {
    const { mode, haUrl, region, layout } = this.saved.config;
    const enabledSources = resolveEnabledSources(this.saved.config);
    return {
      mode,
      haUrl,
      region,
      hasToken: Boolean(this.saved.credentials[credentialKey(haUrl)]),
      hasMiotAccount: this.hasMiotCredential(region),
      enabledSources,
      layout: layout ?? createEmptyLayoutPreferences(),
    };
  }
  connection(): HomeConnection {
    const { mode, haUrl, region } = this.saved.config,
      owner = this.owner;
    const enabledSources = resolveEnabledSources(this.saved.config);
    const hasHaToken = Boolean(haUrl && this.saved.credentials[credentialKey(haUrl)]);
    const hasMiot = this.hasMiotCredential(region);
    return {
      mode,
      simulation: mode === "simulation" && !enabledSources.direct_miot && !enabledSources.external_ha,
      configured:
        mode === "simulation" ||
        (mode === "external_ha"
          ? hasHaToken
          : Boolean(owner)),
      healthy: Boolean(!this.closed && owner?.transport.isHealthy()),
      connectionId: this.closed ? null : (owner?.id ?? null),
      lastVerifiedAt: owner?.transport.getLastVerifiedAt() ?? null,
      error: this.lastError,
      ...(this.connectionError ? { diagnostics: this.connectionError } : {}),
      entityCount: this.entityCount,
      sources: {
        direct_miot: {
          ...this.sourceStatuses.direct_miot,
          enabled: enabledSources.direct_miot,
          configured: hasMiot,
        },
        external_ha: {
          ...this.sourceStatuses.external_ha,
          enabled: enabledSources.external_ha,
          configured: hasHaToken,
        },
        simulation: {
          ...this.sourceStatuses.simulation,
          enabled: enabledSources.simulation,
          configured: true,
        },
      },
    };
  }
  private entityCount = 0;
  private assertOpen() {
    if (this.closed) throw new Error("home_runtime_closed");
  }
  private assertCurrent(generation: number) {
    this.assertOpen();
    if (generation !== this.generation)
      throw new Error("home_connection_changed");
  }
  /** Every mutation of the encrypted envelope is synchronous: no await can split
   * read/modify/commit and concurrent OAuth/configuration writes cannot lose data. */
  private commit(next: SavedHome) {
    // 配置作用域变化时同时丢弃内存快照和持久化 dashboard，避免跨账号串卡。
    const previousScope = this.cacheScope();
    const raw = JSON.stringify(next);
    if (new TextEncoder().encode(raw).byteLength > 32_768)
      throw new Error("home_credential_capacity_exceeded");
    try {
      this.options.vault.set("home", raw);
    } catch {
      if (Object.keys(next.credentials).length > 0) {
        throw new Error("home_credential_store_failed");
      }
    }
    this.saved = next;
    if (previousScope !== this.cacheScope()) {
      this.dashboardSnapshot = undefined;
      try { this.options.cache?.remove(dashboardCacheKey); } catch { /* Cache writes are optional. */ }
    }
  }
  private invalidate() {
    // generation 在清理前递增：所有晚到的网络、OAuth、原生相机结果都凭旧代际失效。
    this.camera?.stopAll();
    void this.stopCamera().catch(() => {});
    ++this.generation;
    this.oauth?.cancelAuthSession();
    this.oauth = undefined;
    for (const controller of this.controllers) controller.abort();
    this.controllers.clear();
    for (const socket of this.sockets) {
      try {
        socket.close();
      } catch {
        /* teardown continues */
      }
    }
    this.sockets.clear();
    this.owner = undefined;
    this.connecting = undefined;
    this.entityCount = 0;
    this.actions.clear();
    this.lastError = null;
    this.connectionError = undefined;
    this.sourceStatuses = {
      direct_miot: { enabled: false, configured: false, healthy: false, entityCount: 0, error: null },
      external_ha: { enabled: false, configured: false, healthy: false, entityCount: 0, error: null },
      simulation: { enabled: false, configured: true, healthy: false, entityCount: 0, error: null },
    };
    // An old queue is allowed to settle as unknown, never to hold new commands.
    this.commandQueue = Promise.resolve();
  }

  async configure(input: HomeSettings): Promise<HomeConfiguration> {
    this.assertOpen();
    if (
      !modes.includes(input.mode) ||
      (input.region !== undefined && !regions.includes(input.region))
    )
      throw new Error("home_invalid_configuration");
    const haUrl =
      input.haUrl !== undefined
        ? input.haUrl.trim()
          ? httpsAddress(input.haUrl.trim())
          : ""
        : this.saved.config.haUrl;
    if (input.mode === "external_ha" && !haUrl)
      throw new Error("home_https_url_required");
    if (
      input.haToken !== undefined &&
      (typeof input.haToken !== "string" ||
        input.haToken.length > 8192 ||
        /[\r\n]/.test(input.haToken))
    )
      throw new Error("home_invalid_token");
    const next = copy(this.saved);
    const enabledSources: Partial<Record<HomeSourceId, boolean>> | undefined = input.enabledSources
      ? {
          direct_miot: Boolean(input.enabledSources.direct_miot),
          external_ha: Boolean(input.enabledSources.external_ha),
          simulation: Boolean(input.enabledSources.simulation),
        }
      : undefined;
    next.config = {
      ...next.config,
      mode: input.mode,
      haUrl,
      region: input.region ?? next.config.region,
      ...(enabledSources ? { enabledSources } : { enabledSources: undefined }),
    };
    if (input.haToken !== undefined) {
      if (!haUrl) throw new Error("home_https_url_required");
      if (input.haToken.trim())
        next.credentials[credentialKey(haUrl)] = input.haToken.trim();
      else delete next.credentials[credentialKey(haUrl)];
    }
    // Stop old work before persistence, including on a failing credential write.
    this.invalidate();
    this.commit(next);
    return this.configuration();
  }

  async setSourceEnabled(source: HomeSourceId, enabled: boolean): Promise<HomeConnection> {
    this.assertOpen();
    const currentSources = resolveEnabledSources(this.saved.config);
    const nextSources: Record<HomeSourceId, boolean> = {
      ...currentSources,
      [source]: enabled,
    };
    const nextMode: HomeMode = nextSources.direct_miot
      ? "direct_miot"
      : nextSources.external_ha
        ? "external_ha"
        : nextSources.simulation
          ? "simulation"
          : "disabled";
    const next = copy(this.saved);
    next.config = {
      ...next.config,
      mode: nextMode,
      enabledSources: nextSources,
    };
    this.invalidate();
    this.commit(next);
    if (nextMode === "disabled") {
      return this.connection();
    }
    return this.connect();
  }

  setApplianceLayout(
    applianceId: string,
    patch: { span?: TileSpan; order?: number },
  ): HomeLayoutPreferences {
    this.assertOpen();
    const next = copy(this.saved);
    let layout = next.config.layout ?? createEmptyLayoutPreferences();
    if (patch.span) {
      layout = updateApplianceSpan(layout, applianceId, patch.span);
    }
    if (patch.order !== undefined) {
      layout = updateApplianceOrder(layout, applianceId, patch.order);
    }
    next.config.layout = layout;
    this.commit(next);
    return layout;
  }

  moveApplianceInRoom(applianceId: string, offset: number): HomeLayoutPreferences {
    this.assertOpen();
    const room = this.cachedDashboard()?.rooms.find(room => room.appliances.some(appliance => appliance.id === applianceId));
    if (!room) throw homeTargetError("home_target_not_found", `No room has appliance ${applianceId}`);
    const order = room.appliances.map(appliance => appliance.id);
    const next = copy(this.saved);
    next.config.layout = moveApplianceToIndexInList(next.config.layout ?? createEmptyLayoutPreferences(), order,
      applianceId, order.indexOf(applianceId) + offset);
    this.commit(next);
    return next.config.layout;
  }

  swapAppliancesInRoom(roomId: string, sourceId: string, targetId: string, language: AppLocale): HomeLayoutPreferences {
    this.assertOpen();
    const room = this.cachedDashboard(language)?.rooms.find(item => item.id === roomId);
    const order = room?.appliances.map(appliance => appliance.id);
    if (!order?.includes(sourceId) || !order.includes(targetId)) {
      throw homeTargetError("home_target_not_found", `Appliances ${sourceId} and ${targetId} are no longer in room ${roomId}`);
    }
    const next = copy(this.saved);
    next.config.layout = swapApplianceOrderInList(next.config.layout ?? createEmptyLayoutPreferences(), order, sourceId, targetId);
    this.commit(next);
    return next.config.layout;
  }

  /** Release only the preview consumer; Agent captures keep their own lease. */
  stopCamera(): Promise<void> {
    ++this.cameraGeneration;
    if (this.cameraSession) this.camera?.closePreview(this.cameraSession);
    this.cameraSession = undefined;
    const pending = this.cameraQueue.then(() => undefined, () => undefined);
    this.cameraQueue = pending;
    return pending;
  }

  startCamera(did: string) {
    this.assertOpen();
    // 预览 session 与连接代际共同校验；新的开流请求会主动关闭旧预览并串行排队。
    const generation = ++this.cameraGeneration;
    const connectionGeneration = this.generation;
    if (this.cameraSession) this.camera?.closePreview(this.cameraSession);
    this.cameraSession = undefined;
    const current = () =>
      !this.closed &&
      generation === this.cameraGeneration &&
      connectionGeneration === this.generation;
    const pending = this.cameraQueue
      .catch(() => {})
      .then(async () => {
        if (!current()) throw new Error("camera_request_cancelled");
        if (!this.owner && this.connecting) {
          await this.connecting;
          if (!current()) throw new Error("camera_request_cancelled");
        }
        if (!this.owner?.directMiot?.listCameraDids().includes(did))
          throw miotCameraError("unsupported");
        if (!this.camera) throw new Error("camera_decoder_unavailable");
        const session = await this.camera.openPreview(did);
        this.cameraSession = session;
        try {
          if (!current()) {
            this.camera.closePreview(session);
            throw new Error("camera_request_cancelled");
          }
          return { sessionId: session, protocol: "native" as const };
        } catch (error) {
          if (this.cameraSession === session) this.cameraSession = undefined;
          throw error;
        }
      });
    this.cameraQueue = pending;
    return pending;
  }

  attachCamera(camera: NativeCamera) { this.camera = camera; }

  async panTiltCamera(
    did: string,
    direction: "left" | "right" | "up" | "down",
  ): Promise<void> {
    this.assertOpen();
    if (!this.owner && this.connecting) {
      await this.connecting;
      this.assertOpen();
    }
    const owner = this.owner;
    if (!owner?.directMiot?.listCameraDids().includes(did))
      throw new Error("camera_device_not_in_connection");
    if (!this.camera) throw new Error("camera_decoder_unavailable");
    await this.camera.panTilt(did, direction);
  }

  async captureCamera(did: string, connectionId: string, signal?: AbortSignal) {
    this.assertOpen();
    const owner = this.owner;
    if (!owner || owner.id !== connectionId || !owner.directMiot?.listCameraDids().includes(did))
      throw cameraCaptureError("ERR_CAMERA_NOT_IN_CONNECTION", "camera_device_not_in_connection");
    if (signal?.aborted) throw cameraCaptureError("ERR_CAMERA_CANCELLED", "camera_request_cancelled");
    const appliance = this.cachedDashboard()?.allAppliances.find(item => item.source === "direct_miot" && item.deviceId === did);
    const powerId = appliance?.capabilities.power?.entityId;
    const power = powerId ? owner.lastKnownSnapshots.get(powerId) : undefined;
    // 刚读到关机状态时直接拒绝抓拍；超过 15 秒的旧状态不足以断言设备已关闭。
    if (power?.state === "off" && Date.now() - Date.parse(power.last_updated) < 15_000) {
      throw miotCameraError("off");
    }
    if (!this.camera) throw cameraCaptureError("ERR_CAMERA_DECODER_UNAVAILABLE", "camera_decoder_unavailable");
    const camera=this.camera;
    const requestId=camera.beginCapture(did);
    const cancel=() => camera.cancelCapture(requestId);
    signal?.addEventListener("abort",cancel,{once:true});
    let frame;
    try { frame=await camera.captureDevice(requestId); } finally { signal?.removeEventListener("abort",cancel); }
    if (signal?.aborted || owner !== this.owner) throw cameraCaptureError("ERR_CAMERA_CANCELLED", "camera_request_cancelled");
    return frame;
  }

  private network(generation: number): typeof fetch {
    return async (input, init) => {
      // 每次请求都绑定连接代际；配置切换后旧响应不能继续进入新连接的业务链。
      this.assertCurrent(generation);
      const controller = new AbortController(),
        upstream = init?.signal;
      const release = () => {
        this.controllers.delete(controller);
        upstream?.removeEventListener("abort", abort);
      };
      const abort = () => {
        controller.abort();
        release();
      };
      if (upstream?.aborted) abort();
      else upstream?.addEventListener("abort", abort, { once: true });
      this.controllers.add(controller);
      try {
        const response = await (this.options.fetch ?? fetch)(input, {
          ...init,
          signal: controller.signal,
        });
        this.assertCurrent(generation);
        if (!response.ok) {
          release();
          return response;
        }
        // Keep the abort relay until the body has settled. Dropping it at the
        // headers would disable both configuration cancellation and HA's timeout.
        return new Proxy(response, {
          get: (target, key) => {
            if (key === "json")
              return async () => {
                try {
                  this.assertCurrent(generation);
                  const value = await target.json();
                  this.assertCurrent(generation);
                  return value;
                } finally {
                  release();
                }
              };
            const value = Reflect.get(target, key, target);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
      } catch (error) {
        release();
        throw error;
      }
    };
  }
  private credentialStore(generation: number): CredentialStore {
    return {
      get: async (key) => {
        this.assertCurrent(generation);
        return this.saved.credentials[key] ?? null;
      },
      set: async (key, value) => {
        this.assertCurrent(generation);
        const next = copy(this.saved);
        next.credentials[key] = value;
        this.commit(next);
      },
      delete: async (key) => {
        this.assertCurrent(generation);
        const next = copy(this.saved);
        delete next.credentials[key];
        this.commit(next);
      },
      restoreIfUnchanged: async (key, attempted, previous) => {
        // Cancellation invalidates normal writes; rollback is a narrow CAS over
        // the current envelope and never restores an old configuration snapshot.
        let current: SavedHome;
        try {
          const raw = this.options.vault.get("home");
          if (!raw) return false;
          current = JSON.parse(raw);
          validateSaved(current);
        } catch { throw new Error("home_credential_store_failed"); }
        this.saved = current;
        if (current.credentials[key] !== attempted) return false;
        const next = copy(current);
        if (previous === null) delete next.credentials[key];
        else next.credentials[key] = previous;
        this.commit(next);
        return true;
      },
    };
  }
  private auth(allowMultiSource = false): MiotOAuthClient {
    this.assertOpen();
    const enabled = resolveEnabledSources(this.saved.config);
    if (this.saved.config.mode !== "direct_miot" && !(allowMultiSource && enabled.direct_miot))
      throw new Error("miot_mode_required");
    return (this.oauth ??= new MiotOAuthClient({
      region: this.saved.config.region,
      redirectUri: `http://homeassistant.local:8123/api/webhook/${this.saved.config.callbackId}`,
      store: this.credentialStore(this.generation),
      crypto: this.crypto,
      fetch: this.network(this.generation),
    }));
  }
  async beginMiotLogin(
    region: MiotRegion = this.saved.config.region,
  ): Promise<MiotAuthSession> {
    const prevSources = resolveEnabledSources(this.saved.config);
    const hasOtherSources = Boolean(this.saved.config.enabledSources && (prevSources.external_ha || prevSources.simulation));
    const configured = this.configure({
      mode: "direct_miot",
      region,
      ...(hasOtherSources ? { enabledSources: { ...prevSources, direct_miot: true } } : {}),
    });
    const generation = this.generation;
    await configured;
    this.assertCurrent(generation);
    return this.auth(true).beginAuthSession();
  }
  interceptMiotCallback(url: string): MiotCallbackResult {
    return this.auth(true).tryInterceptCallbackUrl(url);
  }
  async finishMiotLogin(code: string, isCurrent: () => boolean = () => true): Promise<HomeConnection> {
    const generation = this.generation;
    await this.auth(true).completeAuthWithCode(code, () =>
      !this.closed && generation === this.generation &&
      this.saved.config.mode === "direct_miot" && isCurrent());
    this.assertCurrent(generation);
    return this.connect();
  }
  cancelMiotLogin() {
    this.oauth?.cancelAuthSession();
  }
  async logoutMiot(): Promise<void> {
    const auth = this.auth(true);
    const generation = this.generation;
    await auth.logout();
    this.assertCurrent(generation);
    this.invalidate();
  }

  private registrySocket(url: string, generation: number): HomeRegistrySocket {
    this.assertCurrent(generation);
    const socket = (
      this.options.createWebSocket ?? ((address) => new WebSocket(address))
    )(url);
    this.sockets.add(socket);
    return {
      send: (data) => {
        this.assertCurrent(generation);
        socket.send(data);
      },
      close: () => {
        this.sockets.delete(socket);
        socket.close();
      },
      addEventListener: socket.addEventListener.bind(socket),
      removeEventListener: socket.removeEventListener.bind(socket),
    } as HomeRegistrySocket;
  }
  private guardTransport(
    transport: HaTransportAdapter,
    generation: number,
  ): HaTransportAdapter {
    const run = async <T>(operation: () => Promise<T>): Promise<T> => {
      this.assertCurrent(generation);
      const result = await operation();
      this.assertCurrent(generation);
      return result;
    };
    return {
      fetchState: (id, requiredAttributes) => run(() => transport.fetchState(id, requiredAttributes)),
      callService: (domain, service, data) =>
        run(() => transport.callService(domain, service, data)),
      ...(transport.listStates
        ? { listStates: () => run(() => transport.listStates!()) }
        : {}),
      ...(transport.normalizeServiceData
        ? {
            normalizeServiceData: (
              id: string,
              data: Record<string, unknown>,
            ) => {
              this.assertCurrent(generation);
              return transport.normalizeServiceData!(id, data);
            },
          }
        : {}),
      isHealthy: () =>
        generation === this.generation && !this.closed && transport.isHealthy(),
      getLastVerifiedAt: () => transport.getLastVerifiedAt(),
    };
  }
  private specResolver(generation: number): MiotSpecResolver {
    const cache = this.options.cache;
    return new MiotSpecResolver({
      fetch: this.network(generation),
      ...(cache ? { cache: {
        get: async (key: string) => cache.get(key),
        set: async (key: string, value: string) => { cache.set(key, value); },
      } } : {}),
    });
  }
  /** A fresh connection has a new opaque identity; callers cannot replay an old
   * task's command against a different account, reconnect or app session. */
  connect(): Promise<HomeConnection> {
    this.assertOpen();
    // 连接采用单飞：并发调用共享同一个 Promise，避免重复 discovery 和重复 OAuth。
    if (this.connecting) return this.connecting;
    this.invalidate();
    const generation = this.generation;
    const promise = this.openConnection(generation);
    this.connecting = promise;
    void promise.then(
      () => {
        if (this.connecting === promise) this.connecting = undefined;
      },
      () => {
        if (this.connecting === promise) this.connecting = undefined;
      },
    );
    return promise;
  }
  private async openConnection(generation: number): Promise<HomeConnection> {
    const { mode, haUrl, region, enabledSources: rawMulti } = this.saved.config;
    const enabled = resolveEnabledSources(this.saved.config);
    const activeSources = HOME_SOURCE_IDS.filter((s) => enabled[s]);

    try {
      if (mode === "disabled" || activeSources.length === 0) {
        this.lastError = "home_disabled";
        return this.connection();
      }

      // Single-source classic path (preserves exact error semantics for existing tests)
      if (!rawMulti && activeSources.length === 1) {
        let transport: HaTransportAdapter;
        let definitions: HomeEntityDefinition[];
        let dashboardEntities: Array<HomeEntityDefinition & { source: HomeSourceId }> = [];

        if (mode === "simulation") {
          const now = new Date().toISOString();
          const richCatalog = createRichSimulationCatalog(now);
          // Start study_ceiling off so existing simulation control tests verify off -> on transition
          richCatalog.states["light.study_ceiling"] = {
            entity_id: "light.study_ceiling",
            state: "off",
            attributes: { friendly_name: "演示书房吸顶灯", brightness: 128, color_temp_kelvin: 4000 },
            last_changed: now,
            last_updated: now,
          };
          transport = new InMemoryHaTransportAdapter(richCatalog.states);
          definitions = [
            {
              entity_id: "light.study_ceiling",
              friendly_name: "演示书房吸顶灯",
              domain: "light",
              room: "演示书房",
              supported_features: [
                "turn_on",
                "turn_off",
                "brightness",
                "color_temp",
              ],
              allowed_range: {
                brightness: [1, 255],
                color_temp_kelvin: [2200, 6500],
              },
              is_whitelisted: true,
              max_state_age_ms: 15000,
            },
          ];
          dashboardEntities = richCatalog.entities.map((e) => ({ ...e, source: "simulation" as const }));
          this.sourceStatuses.simulation = {
            enabled: true,
            configured: true,
            healthy: true,
            entityCount: dashboardEntities.length,
            error: null,
          };
        } else if (mode === "external_ha") {
          const token = this.saved.credentials[credentialKey(haUrl)];
          if (!haUrl || !token) throw new Error("home_not_configured");
          const rest = new HomeAssistantRestTransport({
            url: haUrl,
            token,
            fetch: this.network(generation),
          });
          const states = await rest.listStates();
          this.assertCurrent(generation);
          let metadata = new Map<string, HomeEntityMetadata>();
          try {
            metadata = await (this.options.registry ?? readHomeRegistry)(
              haUrl,
              token,
              "",
              { createWebSocket: (url) => this.registrySocket(url, generation) },
            );
          } catch {
            this.assertCurrent(generation);
            this.lastError = "ha_registry_unavailable";
          }
          this.assertCurrent(generation);
          definitions = states.map((state) =>
            defineHaEntity(state, metadata.get(state.entity_id)),
          );
          dashboardEntities = definitions.map((d) => ({ ...d, source: "external_ha" as const }));
          transport = rest;
          this.sourceStatuses.external_ha = {
            enabled: true,
            configured: true,
            healthy: true,
            entityCount: definitions.length,
            error: this.lastError,
          };
        } else {
          const auth = this.auth(true);
          await auth.tokens.getAccessToken();
          this.assertCurrent(generation);
          const direct = new DirectMiotTransportAdapter({
            client: new MiotHttpClient({
              region,
              fetch: this.network(generation),
              getAccessToken: () => auth.tokens.getAccessToken(),
            }),
            specs: this.specResolver(generation),
            allowedEntities: ["*"],
          });
          definitions = await direct.discover();
          dashboardEntities = definitions.map((d) => ({ ...d, source: "direct_miot" as const }));
          transport = direct;
          this.sourceStatuses.direct_miot = {
            enabled: true,
            configured: true,
            healthy: true,
            entityCount: definitions.length,
            error: null,
          };
        }
        this.assertCurrent(generation);
        const guarded = this.guardTransport(transport, generation);
        this.owner = {
          generation,
          id: `${this.sessionId}:${generation}`,
          transport: guarded,
          gateway: new HomeAssistantGateway({
            transport: guarded,
            initialEntities: definitions,
          }),
          uiGateway: new HomeAssistantGateway({
            transport: guarded,
            initialEntities: dashboardEntities,
          }),
          dashboardEntities,
          lastKnownSnapshots: this.cachedStates(),
          ...(transport instanceof DirectMiotTransportAdapter
            ? { directMiot: transport }
            : {}),
        };
        this.entityCount = definitions.length;
        return this.connection();
      }

      // Multi-source concurrent aggregation path
      const subTransports = new Map<HomeSourceId, HaTransportAdapter>();
      const entityOwnerMap = new Map<string, HomeSourceId>();
      const allDefinitions: HomeEntityDefinition[] = [];
      const allDashboardEntities: Array<HomeEntityDefinition & { source: HomeSourceId }> = [];

      const connectSource = async (src: HomeSourceId) => {
        try {
          if (src === "simulation") {
            const now = new Date().toISOString();
            const rich = createRichSimulationCatalog(now);
            const simTransport = new InMemoryHaTransportAdapter(rich.states);
            subTransports.set("simulation", simTransport);
            for (const ent of rich.entities) {
              if (!entityOwnerMap.has(ent.entity_id)) {
                entityOwnerMap.set(ent.entity_id, "simulation");
                allDefinitions.push(ent);
              }
              allDashboardEntities.push({ ...ent, source: "simulation" });
            }
            this.sourceStatuses.simulation = {
              enabled: true,
              configured: true,
              healthy: true,
              entityCount: rich.entities.length,
              error: null,
            };
          } else if (src === "external_ha") {
            const token = this.saved.credentials[credentialKey(haUrl)];
            if (!haUrl || !token) throw new Error("home_not_configured");
            const rest = new HomeAssistantRestTransport({
              url: haUrl,
              token,
              fetch: this.network(generation),
            });
            const states = await rest.listStates();
            this.assertCurrent(generation);
            let metadata = new Map<string, HomeEntityMetadata>();
            try {
              metadata = await (this.options.registry ?? readHomeRegistry)(
                haUrl,
                token,
                "",
                { createWebSocket: (url) => this.registrySocket(url, generation) },
              );
            } catch {
              this.assertCurrent(generation);
            }
            this.assertCurrent(generation);
            const defs = states.map((state) => defineHaEntity(state, metadata.get(state.entity_id)));
            subTransports.set("external_ha", rest);
            for (const d of defs) {
              entityOwnerMap.set(d.entity_id, "external_ha");
              allDefinitions.push(d);
              allDashboardEntities.push({ ...d, source: "external_ha" });
            }
            this.sourceStatuses.external_ha = {
              enabled: true,
              configured: true,
              healthy: true,
              entityCount: defs.length,
              error: null,
            };
          } else if (src === "direct_miot") {
            const auth = this.auth(true);
            await auth.tokens.getAccessToken();
            this.assertCurrent(generation);
            const direct = new DirectMiotTransportAdapter({
              client: new MiotHttpClient({
                region,
                fetch: this.network(generation),
                getAccessToken: () => auth.tokens.getAccessToken(),
              }),
              specs: this.specResolver(generation),
              allowedEntities: ["*"],
            });
            const defs = await direct.discover();
            subTransports.set("direct_miot", direct);
            for (const d of defs) {
              entityOwnerMap.set(d.entity_id, "direct_miot");
              allDefinitions.push(d);
              allDashboardEntities.push({ ...d, source: "direct_miot" });
            }
            this.sourceStatuses.direct_miot = {
              enabled: true,
              configured: true,
              healthy: true,
              entityCount: defs.length,
              error: null,
            };
          }
        } catch (err) {
          this.assertCurrent(generation);
          const diagnostics = transportErrorDetails(err, "home_connection_failed");
          const normErr = String(diagnostics.code);
          this.sourceStatuses[src] = {
            enabled: true,
            configured: src === "simulation",
            healthy: false,
            entityCount: 0,
            error: normErr,
            diagnostics,
          };
          if (!this.lastError) { this.lastError = normErr; this.connectionError = diagnostics; }
        }
      };

      for (const src of activeSources) {
        await connectSource(src);
      }
      this.assertCurrent(generation);

      if (subTransports.size === 0) {
        if (!this.lastError) this.lastError = "home_connection_failed";
        this.owner = undefined;
        this.entityCount = 0;
        return this.connection();
      }

      const compositeTransport: HaTransportAdapter = {
        fetchState: async (entityId, requiredAttributes) => {
          const ownerSrc = entityOwnerMap.get(entityId);
          const t = ownerSrc ? subTransports.get(ownerSrc) : subTransports.values().next().value;
          return t ? t.fetchState(entityId, requiredAttributes) : null;
        },
        callService: async (domain, service, serviceData) => {
          const entityId = String(serviceData.entity_id ?? "");
          const ownerSrc = entityOwnerMap.get(entityId);
          const t = ownerSrc ? subTransports.get(ownerSrc) : subTransports.values().next().value;
          if (!t) return { success: false, error: "No transport for entity" };
          // 复合传输层按 entityId 精确路由，禁止把某个来源的实体命令广播给所有来源。
          return t.callService(domain, service, serviceData);
        },
        listStates: async () => {
          const out: HomeStateSnapshot[] = [];
          for (const [source, t] of subTransports) {
            if (t.listStates) {
              try {
                const states = await t.listStates();
                this.assertCurrent(generation);
                out.push(...states);
                this.sourceStatuses[source] = { ...this.sourceStatuses[source], healthy: t.isHealthy(), error: null, diagnostics: undefined };
              } catch (error) {
                this.assertCurrent(generation);
                const diagnostics = transportErrorDetails(error, "home_state_read_failed");
                this.sourceStatuses[source] = { ...this.sourceStatuses[source], healthy: false, error: String(diagnostics.code), diagnostics };
                const now = new Date().toISOString();
                for (const entity of allDefinitions.filter(entity => entityOwnerMap.get(entity.entity_id) === source)) {
                  out.push({ entity_id: entity.entity_id, state: "unavailable", attributes: { read_error: diagnostics }, last_changed: now, last_updated: now });
                }
              }
            }
          }
          return out;
        },
        normalizeServiceData: (entityId, data) => {
          const ownerSrc = entityOwnerMap.get(entityId);
          const t = ownerSrc ? subTransports.get(ownerSrc) : undefined;
          return t?.normalizeServiceData ? t.normalizeServiceData(entityId, data) : data;
        },
        isHealthy: () => Array.from(subTransports.values()).some((t) => t.isHealthy()),
        getLastVerifiedAt: () => {
          for (const t of subTransports.values()) {
            const v = t.getLastVerifiedAt();
            if (v) return v;
          }
          return null;
        },
      };

      const guarded = this.guardTransport(compositeTransport, generation);
      this.owner = {
        generation,
        id: `${this.sessionId}:${generation}`,
        transport: guarded,
        gateway: new HomeAssistantGateway({
          transport: guarded,
          initialEntities: allDefinitions,
        }),
        uiGateway: new HomeAssistantGateway({
          transport: guarded,
          initialEntities: allDashboardEntities,
        }),
        dashboardEntities: allDashboardEntities,
        lastKnownSnapshots: this.cachedStates(),
        directMiot: subTransports.get("direct_miot") as
          | DirectMiotTransportAdapter
          | undefined,
      };
      this.entityCount = allDashboardEntities.length;
      if (subTransports.size > 0) { this.lastError = null; this.connectionError = undefined; }
      return this.connection();
    } catch (error) {
      this.assertCurrent(generation);
      this.connectionError = transportErrorDetails(error, "home_connection_failed");
      this.lastError = String(this.connectionError.code);
      this.owner = undefined;
      this.entityCount = 0;
      return this.connection();
    }
  }

  async dashboard(
    lang: AppLocale = "zh-CN",
  ): Promise<HomeDashboardModel> {
    this.assertOpen();
    if (!this.owner && this.saved.config.mode !== "disabled") {
      await (this.connecting ?? this.connect());
    }
    const owner = this.owner;
    if (!owner) {
      return this.cachedDashboard(lang) ?? buildHomeDashboardModel([], this.saved.config.layout, lang);
    }
    const states = await owner.uiGateway.getStates();
    this.assertCurrent(owner.generation);
    const sourceErrors = new Map<HomeSourceId, JsonObject>();
    const entitySources = new Map(owner.dashboardEntities.map(entity => [entity.entity_id, entity.source]));
    for (const s of states) {
      const source = entitySources.get(s.entity_id);
      if (s.read_error && source) sourceErrors.set(source, s.read_error);
      if (s.snapshot && !s.read_error) {
        owner.lastKnownSnapshots.set(s.entity_id, s.snapshot);
      }
    }
    for (const source of new Set(entitySources.values())) {
      const error = sourceErrors.get(source);
      if (error) this.sourceStatuses[source] = { ...this.sourceStatuses[source], healthy: false, error: String(error.code), diagnostics: error };
      else if (this.sourceStatuses[source].diagnostics) this.sourceStatuses[source] = { ...this.sourceStatuses[source], healthy: true, error: null, diagnostics: undefined };
    }
    const snapshotMap = new Map(
      states.map((s) => {
        const snapshot = s.read_error
          ? owner.lastKnownSnapshots.get(s.entity_id) ?? s.snapshot
          : s.snapshot ?? owner.lastKnownSnapshots.get(s.entity_id) ?? null;
        return [s.entity_id, snapshot && s.read_error
          ? { ...snapshot, attributes: { ...snapshot.attributes, read_error: s.read_error } }
          : snapshot] as const;
      }),
    );
    const rawRecords: RawHomeEntityRecord[] = owner.dashboardEntities.map((ent) => ({
      ...ent,
      snapshot: snapshotMap.get(ent.entity_id) ?? null,
    }));
    // An unavailable source has no fresh directory; keep its previous cards.
    // These display records never become gateway entities or control bindings.
    rawRecords.push(...(this.dashboardSnapshot?.records.filter((record) => {
      const status = record.source && this.sourceStatuses[record.source];
      return status && status.enabled && !status.healthy && !snapshotMap.has(record.entity_id);
    }) ?? []));
    const cameraDeviceIds = this.sourceStatuses.direct_miot.enabled && !this.sourceStatuses.direct_miot.healthy
      ? this.dashboardSnapshot?.cameraDeviceIds ?? []
      : owner.directMiot?.listCameraDids() ?? [];
    this.dashboardSnapshot = { scope: this.cacheScope(), records: rawRecords, cameraDeviceIds };
    try {
      this.options.cache?.set(dashboardCacheKey, JSON.stringify(this.dashboardSnapshot));
    } catch { /* Keep the live dashboard when the cache cannot be written. */ }
    return this.buildDashboard(rawRecords, cameraDeviceIds, lang);
  }

  private buildDashboard(
    rawRecords: RawHomeEntityRecord[],
    cameraDeviceIds: string[],
    lang: AppLocale,
  ): HomeDashboardModel {
    const dashboard = buildHomeDashboardModel(
      rawRecords,
      this.saved.config.layout,
      lang,
    );
    for (const appliance of dashboard.allAppliances) {
      if (
        appliance.source !== "direct_miot" ||
        !appliance.capabilities.visionStream
      )
        continue;
      const vision = appliance.capabilities.visionStream;
      vision.playbackKind =
        cameraDeviceIds.includes(appliance.deviceId) ? "native" : "unsupported";
      const powerState = rawRecords.find(
        (record) => record.entity_id === appliance.capabilities.power?.entityId,
      )?.snapshot?.state;
      if (powerState === "on" || powerState === "off")
        vision.cameraOn = powerState === "on";
      vision.streamActive = false;
      delete vision.resolutionBadge;
      vision.statusText =
        vision.playbackKind === "native"
          ? lang === "en-US"
            ? "Open to view"
            : "打开详情查看画面"
          : lang === "en-US"
            ? "Video not connected"
            : "实时视频暂未接通";
    }
    return dashboard;
  }

  async list(query = "", offset = 0) {
    this.assertOpen();
    if (!this.owner) await (this.connecting ?? this.connect());
    const owner = this.owner;
    if (!owner)
      return {
        devices: [],
        total: 0,
        next_offset: null,
        ...this.connection(),
        instruction: "家居未连接，不能声称读取或控制了真实设备。",
      };
    const result = await listHomeDevices(query, Math.max(0, Number.isInteger(offset) ? offset : 0), owner.gateway);
    this.assertCurrent(owner.generation);
    const { simulation } = this.connection();
    return {
      ...result,
      // 与未连接分支保持同一形状：调用方无论成功与否都能读到 error/diagnostics。
      ...this.connection(),
      devices: result.devices.map(device => ({
        ...device,
        simulation: this.isSimulatedEntity(owner, device.entity_id),
      })),
      simulation,
      connectionId: owner.id,
      instruction:
        simulation
          ? "离线演示数据，未读取或控制真实设备。"
          : result.instruction,
    };
  }

  /** Project dashboard appliances and their page controls for voice/Pi tools. */
  async listCapabilities(query = "", offset = 0): Promise<HomeCapabilityListResult> {
    this.assertOpen();
    const dashboard = await this.dashboard();
    const connection = this.connection();
    const page = Math.max(0, Number.isInteger(offset) ? offset : 0);
    const documents = dashboard.allAppliances.map(appliance => ({
      id: appliance.id,
      name: appliance.displayName ?? appliance.name,
      context: [
        appliance.name, appliance.displayName, appliance.room, appliance.sourceLabel,
        appliance.archetype, appliance.icon,
        ...(appliance.capabilities.controls ?? []).map(control => control.label),
        ...appliance.capabilities.telemetry.map(metric => metric.label),
      ].filter(Boolean).join(" "),
      appliance,
    }));
    const ranked = query.trim()
      ? rankDocuments(query, documents).map(match => documents.find(doc => doc.id === match.id)!)
      : documents;
    const devices = ranked.slice(page, page + 30).map(({ appliance }) => ({
      applianceId: appliance.id,
      deviceId: appliance.deviceId,
      name: appliance.displayName ?? appliance.name,
      room: appliance.room,
      source: appliance.source,
      sourceLabel: appliance.sourceLabel,
      online: appliance.online,
      active: appliance.isActive,
      simulation: appliance.source === "simulation",
      telemetry: appliance.capabilities.telemetry.map(metric => ({
        label: metric.label, value: metric.value, ...(metric.unit ? { unit: metric.unit } : {}),
      })),
      controls: (appliance.capabilities.controls ?? []).map(projectCapability),
    }));
    return {
      total: ranked.length,
      next_offset: page + devices.length < ranked.length ? page + devices.length : null,
      devices,
      connectionId: connection.connectionId,
      simulation: connection.simulation,
      instruction: !dashboard.totalAppliances
        ? "家中没有已连接设备；先确认家居服务已连接，不要推测设备或房间。"
        : !devices.length
          ? "没有匹配的设备；改用房间、设备类型或能力关键词重试，不要臆造 applianceId 或 controlId。"
          : "使用 applianceId、controlId 和目标值控制；verified 才代表设备已回读确认，其余按回执说明。",
    };
  }

  /** Convert one page control plus the requested value into the page's exact command. */
  async controlCapability(
    input: { connectionId: string; applianceId: string; controlId: string; value?: unknown },
    action: HomeAction,
    beforeControl?: (command: ApplianceControlCommand, targetValue: unknown) => void,
  ): Promise<HomeControlResult & { target_value?: unknown }> {
    this.assertOpen();
    const dashboard = await this.dashboard();
    const connection = this.connection();
    if (!connection.connectionId || connection.connectionId !== input.connectionId) {
      throw homeTargetError("home_connection_changed", "家居连接已变化，请重新查询设备");
    }
    const appliance = dashboard.allAppliances.find(item => item.id === input.applianceId);
    if (!appliance) {
      throw homeTargetError("home_appliance_not_found", `未找到设备 ${input.applianceId}`);
    }
    const control = (appliance.capabilities.controls ?? []).find(item => item.id === input.controlId);
    if (!control) {
      throw homeTargetError("home_control_not_found", `设备 ${appliance.name} 没有能力 ${input.controlId}`);
    }
    if (control.kind === "metric" || (control.kind !== "action" && !control.controllable) || !appliance.online) {
      throw homeTargetError("home_control_unavailable", `设备 ${appliance.name} 的 ${control.label} 当前不可控制`);
    }
    const { command, targetValue } = applianceControlCommand(
      control,
      coerceControlValue(control, input.value),
    );
    // Caller records intent before the side effect so a crash keeps the action unknown.
    beforeControl?.(command, targetValue);
    const result = await this.control(
      {
        entity_id: command.entity_id,
        domain: command.domain,
        service: command.service,
        // The page-control builder emits JSON-compatible values; the transport
        // contract narrows them to JsonObject at this boundary.
        service_data: (command.service_data ?? {}) as JsonObject,
      },
      { connectionId: input.connectionId, requestId: action.requestId, signal: action.signal },
    );
    return { ...result, target_value: targetValue };
  }

  private isSimulatedEntity(owner: ConnectionOwner, entityId: string): boolean {
    const source = owner.dashboardEntities.find(entity => entity.entity_id === entityId)?.source;
    return source ? source === "simulation" : this.connection().simulation;
  }
  /** requestId is an authenticated UI event/tool-call identity, not model text.
   * Consume it before queueing. Failures and unknown outcomes are never replayed. */
  control(
    command: HomeControlCommand,
    action: HomeAction,
  ): Promise<HomeControlResult> {
    this.assertOpen();
    if (action.signal?.aborted)
      return Promise.reject(new Error("home_action_cancelled"));
    const owner = this.owner;
    if (!owner || action.connectionId !== owner.id)
      return Promise.reject(homeTargetError("home_connection_changed", "home_connection_changed"));
    if (!/^[a-zA-Z0-9_.:-]{1,160}$/.test(action.requestId))
      return Promise.reject(new Error("home_invalid_request_id"));
    if (this.actions.has(action.requestId))
      return Promise.reject(new Error("home_action_already_consumed"));
    if (this.actions.size >= 256)
      return Promise.reject(new Error("home_action_capacity_exceeded"));
    this.actions.add(action.requestId);
    const requestId = action.requestId;
    const captured = copy(command);
    const simulation = this.isSimulatedEntity(owner, captured.entity_id);
    const abort = () => {
      if (owner.generation === this.generation) this.invalidate();
    };
    action.signal?.addEventListener("abort", abort, { once: true });
    const pending = this.commandQueue.then(
      async (): Promise<HomeControlResult> => {
        try {
          if (action.signal?.aborted) throw new Error("home_action_cancelled");
          this.assertCurrent(owner.generation);
          const targetGateway = owner.dashboardEntities.some((e) => e.entity_id === captured.entity_id)
            ? owner.uiGateway
            : owner.gateway;
          const receipt = await targetGateway.executeCommand(captured);
          this.assertCurrent(owner.generation);
          return {
            receipt,
            simulation,
            connectionId: owner.id,
            instruction: simulation
              ? "仅离线演示，未控制真实设备。"
              : homeControlInstruction(receipt),
          };
        } catch (error) {
          const diagnostics = transportErrorDetails(error, "home_execution_failed");
          // 执行链失败无法证明设备未被操作，统一回执 unknown，并保留原始诊断供调用方判断。
          return {
            simulation,
            connectionId: owner.id,
            receipt: {
              schema_version: "0.2",
              receipt_id: `home_${randomUUID()}`,
              action_id: requestId,
              task_id: null,
              receipt_seq: 1,
              executor_id: "lulu_home_runtime",
              recorded_at: new Date().toISOString(),
              status: "unknown",
              reason_code:
                this.closed || owner.generation !== this.generation
                  ? "connection_changed_requires_verification"
                  : String(diagnostics.code),
              readbacks: [],
              diagnostics: { stage: "execution", error: diagnostics },
            },
            instruction:
              "操作结果未知。依据 diagnostics.error 说明实际失败原因；不得自动重试或声称已完成。",
          };
        } finally {
          action.signal?.removeEventListener("abort", abort);
        }
      },
    );
    this.commandQueue = pending.catch(() => {});
    return pending;
  }
  suspend(): void {
    if (!this.closed) this.invalidate();
  }
  close(): void {
    if (!this.closed) {
      this.closed = true;
      this.invalidate();
    }
  }
}
