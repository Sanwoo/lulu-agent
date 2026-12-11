import { ignoreNativeCleanup } from "./best-effort.js";
import {
  isTerminalPortError,
  replaceNativePort,
  setNativePortForeground,
  stopNativePort,
} from "./native-port-lifecycle.js";
import {
  normalizeDetectedFaces,
  toDeviceCameraFacesFrame,
  toDeviceCameraFrame,
} from "./device-camera-frame.js";
import { randomUUID } from "node:crypto";
import type {
  CroppedPortraitOptions,
  CroppedPortraitResult,
  DetectedCameraFace,
  DeviceCameraFacesFrame,
  DeviceCameraFrame,
} from "../plugins/core/contracts.js";
import type {
  NativeDeviceCameraFacesFrame,
  NativeDeviceCameraFrame,
  NativeDeviceCameraPort,
  VisionBrokerAttachOptions,
} from "../../shared/plugin-api/index.js";
import { abortableSleep } from "../../shared/abortable-sleep.js";
import { createStageError } from "../../shared/stage-error.js";

export type {
  DetectedCameraFace,
  NativeDeviceCameraFacesFrame,
  NativeDeviceCameraFrame,
  NativeDeviceCameraPort,
  VisionBrokerAttachOptions,
};

export type DeviceCameraFacing = "front" | "back";
export type DeviceCameraDimension = 320 | 640 | 1280;
export type DeviceCameraPermission = "granted" | "denied" | "undetermined" | "unavailable";

interface SubscriberRecord {
  readonly id: string;
  readonly maxDimension: DeviceCameraDimension;
  readonly maxFps: number;
  readonly minIntervalMs: number;
  readonly includeJpeg: boolean;
  readonly onFrame: (frame: DeviceCameraFrame | DeviceCameraFacesFrame) => Promise<void> | void;
  lastDispatchedAtMs: number;
  inFlight: boolean;
  closed: boolean;
}

interface FacingSlot {
  readonly facing: DeviceCameraFacing;
  desiredSessionId?: string;
  activeSessionId?: string;
  openingPromise?: Promise<string>;
  appliedDimension: DeviceCameraDimension;
  appliedFps: number;
  pumpToken: number;
  activePumpToken: number | null;
  sleepAbort?: AbortController;
  readonly subscribers: Map<string, SubscriberRecord>;
  readonly oneshotHolders: Map<string, { readonly maxDimension: DeviceCameraDimension }>;
}

const MIN_SUBSCRIBER_FPS = 1;
const MAX_SUBSCRIBER_FPS = 15;
const DEFAULT_SUBSCRIBER_FPS = 5;
const ONESHOT_FALLBACK_FPS = 5;

function createCameraError(
  stage: string,
  code: string,
  reason: string,
  options: { cause?: unknown; staleEpoch?: boolean } = {},
): Error {
  return createStageError({ stage, code, reason }, options.staleEpoch ? { staleEpoch: true } : {});
}

function isStaleEpochCameraError(error: unknown): boolean {
  return Boolean(
    error && typeof error === "object" && (error as { staleEpoch?: unknown }).staleEpoch === true,
  );
}

const CAMERA_TERMINAL_PUMP_ERROR_CODES = [
  "ERR_DEVICE_CAMERA_SESSION_MISSING",
  "ERR_DEVICE_CAMERA_CLOSED",
  "ERR_DEVICE_CAMERA_RUNTIME",
  "ERR_DEVICE_CAMERA_BACKGROUNDED",
] as const;

function isTerminalPumpSessionError(error: unknown): boolean {
  return isTerminalPortError(error, CAMERA_TERMINAL_PUMP_ERROR_CODES);
}

function normalizeDimension(raw: number | undefined): DeviceCameraDimension {
  if (raw === 320 || raw === 640 || raw === 1280) return raw;
  if (raw === undefined) return 640;
  if (raw <= 320) return 320;
  if (raw <= 640) return 640;
  return 1280;
}

function clampFps(raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw)) return DEFAULT_SUBSCRIBER_FPS;
  return Math.max(MIN_SUBSCRIBER_FPS, Math.min(MAX_SUBSCRIBER_FPS, Math.round(raw)));
}

function hasDemand(slot: FacingSlot): boolean {
  return slot.subscribers.size > 0 || slot.oneshotHolders.size > 0;
}

function computeTargetDimension(slot: FacingSlot): DeviceCameraDimension {
  let maxDim: DeviceCameraDimension = 320;
  let any = false;
  for (const sub of slot.subscribers.values()) {
    any = true;
    if (sub.maxDimension > maxDim) maxDim = sub.maxDimension;
  }
  for (const holder of slot.oneshotHolders.values()) {
    any = true;
    if (holder.maxDimension > maxDim) maxDim = holder.maxDimension;
  }
  return any ? maxDim : 640;
}

function computeMaxSubscriberDimension(slot: FacingSlot): DeviceCameraDimension {
  let maxJpegDim: DeviceCameraDimension = 320;
  let anyJpeg = false;
  let maxAnyDim: DeviceCameraDimension = 320;
  let any = false;
  for (const sub of slot.subscribers.values()) {
    any = true;
    if (sub.maxDimension > maxAnyDim) maxAnyDim = sub.maxDimension;
    if (sub.includeJpeg) {
      anyJpeg = true;
      if (sub.maxDimension > maxJpegDim) maxJpegDim = sub.maxDimension;
    }
  }
  if (anyJpeg) return maxJpegDim;
  return any ? maxAnyDim : 640;
}

function computeTargetFps(slot: FacingSlot): number {
  let maxFps = 0;
  for (const sub of slot.subscribers.values()) {
    if (sub.maxFps > maxFps) maxFps = sub.maxFps;
  }
  return maxFps > 0 ? maxFps : ONESHOT_FALLBACK_FPS;
}

function shouldDispatchFrame(sub: SubscriberRecord, now: number): boolean {
  if (sub.closed || sub.inFlight) return false;
  return !(sub.lastDispatchedAtMs > 0 && now - sub.lastDispatchedAtMs + 2 < sub.minIntervalMs);
}

function computePumpIntervalMs(slot: FacingSlot): number {
  return Math.max(20, Math.floor(1000 / computeTargetFps(slot)));
}

/**
 * Multiplexes native front/back phone camera sessions across concurrent plugins:
 * - Ref-counted per-lens hardware sharing (`max(maxDimension)`, `max(maxFps)`)
 * - Per-subscriber rate gating and single-frame-in-flight backpressure
 * - Immediate hardware release on last unsubscribe or app backgrounding, with seamless
 *   `previewSessionId` rebinding when returning to foreground.
 */
export class VisionBroker {
  private port: NativeDeviceCameraPort | null = null;
  private useSampleStream = false;
  private foregroundActive = true;
  private foregroundEpoch = 0;
  private closed = false;

  private readonly slots: Record<DeviceCameraFacing, FacingSlot> = {
    front: {
      facing: "front",
      appliedDimension: 640,
      appliedFps: DEFAULT_SUBSCRIBER_FPS,
      pumpToken: 0,
      activePumpToken: null,
      subscribers: new Map(),
      oneshotHolders: new Map(),
    },
    back: {
      facing: "back",
      appliedDimension: 640,
      appliedFps: DEFAULT_SUBSCRIBER_FPS,
      pumpToken: 0,
      activePumpToken: null,
      subscribers: new Map(),
      oneshotHolders: new Map(),
    },
  };

  attachNativePort(
    port: NativeDeviceCameraPort | null,
    options: VisionBrokerAttachOptions = {},
  ): void {
    replaceNativePort({
      stage: "device-camera",
      previous: this.port,
      next: port,
      disposePrevious: false,
      teardownPrevious: () => this.teardownActiveSessions(false),
      applyNext: () => {
        this.port = port;
        this.useSampleStream = Boolean(options.useSampleStream);
      },
      foreground: port && !this.closed ? this.foregroundActive : undefined,
      afterAttach:
        port && !this.closed
          ? () => {
              if (this.foregroundActive) this.resumeSubscribedSlots();
            }
          : undefined,
    });
  }

  setForegroundActive(active: boolean): void {
    if (this.foregroundActive === active) return;
    this.foregroundActive = active;
    this.foregroundEpoch += 1;

    if (!active) {
      this.teardownActiveSessions(false);
      try {
        this.port?.setForeground(false);
        this.port?.stopAll();
      } catch (error) { ignoreNativeCleanup("device-camera", error); }
      return;
    }

    if (this.closed || !this.port) return;
    setNativePortForeground("device-camera", this.port, true);
    this.resumeSubscribedSlots();
  }

  permissionStatus(): DeviceCameraPermission {
    if (this.closed || !this.port) return "unavailable";
    const raw = this.port.permission();
    if (raw === "granted" || raw === "denied" || raw === "undetermined") {
      return raw;
    }
    if (this.useSampleStream && typeof this.port.openSample === "function") {
      return "granted";
    }
    return "unavailable";
  }

  async requestPermission(): Promise<"granted" | "denied" | "unavailable"> {
    if (this.closed || !this.port) return "unavailable";
    const raw = await this.port.requestPermission();
    if (raw === "granted" || raw === "denied") {
      return raw;
    }
    if (this.useSampleStream && typeof this.port.openSample === "function") {
      return "granted";
    }
    return "unavailable";
  }

  async captureFrame(options: {
    facing: DeviceCameraFacing;
    maxDimension?: DeviceCameraDimension;
  }): Promise<DeviceCameraFrame> {
    const slot = this.resolveAndValidateSlot(options.facing, "vision.captureFrame");
    const maxDimension = normalizeDimension(options.maxDimension);
    const holderId = randomUUID();
    // one-shot 也在 finally 前占住硬件需求，避免拍摄期间最后一个订阅者退出导致会话被提前关闭。
    slot.oneshotHolders.set(holderId, { maxDimension });

    try {
      const sessionId = await this.ensureSlotSession(slot, "vision.captureFrame");
      const port = this.requirePort("vision.captureFrame");
      const raw = await port.captureFrame(sessionId, maxDimension, 0);
      return toDeviceCameraFrame(raw, slot.facing);
    } finally {
      slot.oneshotHolders.delete(holderId);
      this.reconcileOrCloseSlot(slot);
    }
  }

  async captureFaces(options: {
    facing: DeviceCameraFacing;
    maxDimension?: DeviceCameraDimension;
  }): Promise<DeviceCameraFacesFrame> {
    const slot = this.resolveAndValidateSlot(options.facing, "vision.captureFaces");
    const maxDimension = normalizeDimension(options.maxDimension);
    const holderId = randomUUID();
    slot.oneshotHolders.set(holderId, { maxDimension });

    try {
      const sessionId = await this.ensureSlotSession(slot, "vision.captureFaces");
      const port = this.requirePort("vision.captureFaces");
      if (port.captureFaces) {
        const raw = await port.captureFaces(sessionId, 0);
        return toDeviceCameraFacesFrame(raw, slot.facing);
      }
      const raw = await port.captureFrame(sessionId, maxDimension, 0);
      return toDeviceCameraFacesFrame(raw, slot.facing);
    } finally {
      slot.oneshotHolders.delete(holderId);
      this.reconcileOrCloseSlot(slot);
    }
  }

  async captureCroppedPortrait(options: CroppedPortraitOptions): Promise<CroppedPortraitResult> {
    const slot = this.resolveAndValidateSlot(options.facing, "vision.captureCroppedPortrait");
    const holderId = randomUUID();
    slot.oneshotHolders.set(holderId, { maxDimension: 640 });

    try {
      const sessionId = await this.ensureSlotSession(slot, "vision.captureCroppedPortrait");
      const port = this.requirePort("vision.captureCroppedPortrait");
      if (!port.captureCroppedPortrait) {
        throw createCameraError(
          "vision.captureCroppedPortrait",
          "ERR_DEVICE_CAMERA_UNAVAILABLE",
          "Attached native camera port does not implement captureCroppedPortrait",
        );
      }
      const res = await port.captureCroppedPortrait(
        sessionId,
        options.x,
        options.y,
        options.width,
        options.height,
        options.portraitId ?? "",
        options.maxDimension ?? 320,
        options.jpegQuality ?? 84,
      );
      return {
        uri: res.uri,
        portraitId: res.portraitId,
        width: res.width,
        height: res.height,
        byteLength: res.byteLength,
        ...(res.capturedMonotonicMs !== undefined && res.capturedMonotonicMs > 0
          ? { capturedMonotonicMs: res.capturedMonotonicMs }
          : {}),
      };
    } finally {
      slot.oneshotHolders.delete(holderId);
      this.reconcileOrCloseSlot(slot);
    }
  }

  deletePortrait(portraitIdOrUri: string): boolean {
    if (this.closed) {
      throw createCameraError("vision.deletePortrait", "ERR_DEVICE_CAMERA_CLOSED", "VisionBroker is closed");
    }
    const port = this.requirePort("vision.deletePortrait");
    if (!port.deletePortrait) {
      throw createCameraError(
        "vision.deletePortrait",
        "ERR_DEVICE_CAMERA_UNAVAILABLE",
        "Attached native camera port does not implement deletePortrait",
      );
    }
    return port.deletePortrait(portraitIdOrUri);
  }

  cameraHfovDeg(facing: DeviceCameraFacing): number | null {
    if (this.closed || !this.port?.cameraHfovDeg) return null;
    const deg = this.port.cameraHfovDeg(facing);
    return typeof deg === "number" && Number.isFinite(deg) && deg > 0 ? deg : null;
  }

  async subscribeFrames(
    options: {
      facing: DeviceCameraFacing;
      maxDimension?: DeviceCameraDimension;
      maxFps?: number;
      includeJpeg?: true;
    },
    onFrame: (frame: DeviceCameraFrame) => Promise<void> | void,
  ): Promise<{ readonly previewSessionId: string; close(): void }>;
  async subscribeFrames(
    options: {
      facing: DeviceCameraFacing;
      maxDimension?: DeviceCameraDimension;
      maxFps?: number;
      includeJpeg: false;
    },
    onFrame: (frame: DeviceCameraFacesFrame) => Promise<void> | void,
  ): Promise<{ readonly previewSessionId: string; close(): void }>;
  async subscribeFrames(
    options: {
      facing: DeviceCameraFacing;
      maxDimension?: DeviceCameraDimension;
      maxFps?: number;
      includeJpeg?: boolean;
    },
    onFrame: ((frame: DeviceCameraFrame) => Promise<void> | void) | ((frame: DeviceCameraFacesFrame) => Promise<void> | void),
  ): Promise<{ readonly previewSessionId: string; close(): void }> {
    const slot = this.resolveAndValidateSlot(options.facing, "vision.subscribeFrames");
    const maxDimension = normalizeDimension(
      options.includeJpeg === false ? (options.maxDimension ?? 320) : options.maxDimension,
    );
    const maxFps = clampFps(options.maxFps);
    const sub: SubscriberRecord = {
      id: randomUUID(),
      maxDimension,
      maxFps,
      minIntervalMs: 1000 / maxFps,
      includeJpeg: options.includeJpeg !== false,
      onFrame: onFrame as SubscriberRecord["onFrame"],
      lastDispatchedAtMs: 0,
      inFlight: false,
      closed: false,
    };

    slot.subscribers.set(sub.id, sub);
    let sessionId: string;
    try {
      sessionId = await this.ensureSlotSession(slot, "vision.subscribeFrames");
    } catch (error) {
      sub.closed = true;
      slot.subscribers.delete(sub.id);
      this.reconcileOrCloseSlot(slot);
      throw error;
    }

    this.ensurePumpRunning(slot);

    return {
      previewSessionId: sessionId,
      close: () => {
        if (sub.closed) return;
        sub.closed = true;
        slot.subscribers.delete(sub.id);
        this.reconcileOrCloseSlot(slot);
      },
    };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    // 推进 epoch 让仍在等待的开流任务失效，随后统一关闭两个镜头的原生会话。
    this.foregroundEpoch += 1;
    this.teardownActiveSessions(true);
    stopNativePort("device-camera", this.port, { dispose: true });
    this.port = null;
  }

  private requirePort(stage: string): NativeDeviceCameraPort {
    if (this.closed || !this.port) {
      throw createCameraError(
        stage,
        "ERR_DEVICE_CAMERA_UNAVAILABLE",
        "Native phone camera host is not attached",
      );
    }
    return this.port;
  }

  private resolveAndValidateSlot(facing: DeviceCameraFacing, stage: string): FacingSlot {
    if (facing !== "front" && facing !== "back") {
      throw createCameraError(
        stage,
        "ERR_INVALID_CAMERA_FACING",
        `Unsupported camera facing "${String(facing)}"; expected "front" or "back"`,
      );
    }
    this.requirePort(stage);
    if (!this.foregroundActive) {
      throw createCameraError(
        stage,
        "ERR_DEVICE_CAMERA_BACKGROUNDED",
        "Phone camera cannot be accessed while app is in background",
      );
    }
    const perm = this.permissionStatus();
    if (perm === "denied") {
      throw createCameraError(
        stage,
        "ERR_CAMERA_PERMISSION_DENIED",
        "Camera permission is denied by OS settings",
      );
    }
    if (perm === "undetermined") {
      throw createCameraError(
        stage,
        "ERR_CAMERA_PERMISSION_UNDETERMINED",
        "Camera permission is undetermined; call requestPermission() first",
      );
    }
    if (perm === "unavailable") {
      throw createCameraError(
        stage,
        "ERR_DEVICE_CAMERA_UNAVAILABLE",
        "Phone camera hardware is unavailable on this host",
      );
    }
    return this.slots[facing];
  }

  private async ensureSlotSession(slot: FacingSlot, stage: string): Promise<string> {
    while (true) {
      const port = this.requirePort(stage);
      if (!this.foregroundActive) {
        throw createCameraError(
          stage,
          "ERR_DEVICE_CAMERA_BACKGROUNDED",
          "Phone camera cannot be accessed while app is in background",
        );
      }
      if (!hasDemand(slot)) {
        slot.desiredSessionId = undefined;
        throw createCameraError(
          stage,
          "ERR_DEVICE_CAMERA_CLOSED",
          "Camera session demand ended before opening",
        );
      }

      if (slot.activeSessionId) {
        this.reconcileSlotConfig(slot);
        if (slot.activeSessionId) {
          return slot.activeSessionId;
        }
      }

      if (slot.openingPromise) {
        try {
          const openedId = await slot.openingPromise;
          if (this.closed || !this.foregroundActive) {
            throw createCameraError(
              stage,
              "ERR_DEVICE_CAMERA_BACKGROUNDED",
              "Camera session paused before subscriber attached",
            );
          }
          if (!hasDemand(slot)) {
            throw createCameraError(
              stage,
              "ERR_DEVICE_CAMERA_CLOSED",
              "Camera session demand ended while opening",
            );
          }
          if (!slot.activeSessionId) {
            continue;
          }
          this.reconcileSlotConfig(slot);
          return slot.activeSessionId ?? openedId;
        } catch (error) {
          if (
            isStaleEpochCameraError(error) &&
            !this.closed &&
            this.foregroundActive &&
            hasDemand(slot)
          ) {
            continue;
          }
          throw error;
        }
      }

      const desiredDim = computeTargetDimension(slot);
      const desiredFps = computeTargetFps(slot);
      const requestedSessionId = slot.desiredSessionId ?? (slot.desiredSessionId = randomUUID());
      // 异步开流可能跨过后台切换；epoch 不一致时必须回收刚拿到的会话，不能把它当作当前会话。
      const epochAtStart = this.foregroundEpoch;
      const openCall =
        this.useSampleStream && typeof port.openSample === "function"
          ? port.openSample.bind(port)
          : port.openSession.bind(port);

      let openTask: Promise<string> | undefined;
      const launchedTask = (async () => {
        let actualId: string;
        try {
          actualId = await openCall(slot.facing, desiredDim, desiredFps, requestedSessionId);
        } catch (error) {
          if (
            this.foregroundEpoch !== epochAtStart &&
            !this.closed &&
            this.foregroundActive &&
            hasDemand(slot)
          ) {
            throw createCameraError(
              stage,
              "ERR_DEVICE_CAMERA_BACKGROUNDED",
              "Foreground epoch advanced while camera session was opening",
              { cause: error, staleEpoch: true },
            );
          }
          throw error;
        }

        if (
          this.closed ||
          !this.foregroundActive ||
          this.foregroundEpoch !== epochAtStart ||
          !hasDemand(slot)
        ) {
          const claimedByCurrentEpoch =
            slot.activeSessionId === actualId ||
            (slot.openingPromise !== undefined &&
              slot.openingPromise !== openTask &&
              slot.desiredSessionId === actualId);
          if (!claimedByCurrentEpoch) {
            try {
              port.closeSession(actualId);
            } catch (error) { ignoreNativeCleanup("device-camera", error); }
          }
          if (!hasDemand(slot)) {
            slot.desiredSessionId = undefined;
            throw createCameraError(
              stage,
              "ERR_DEVICE_CAMERA_CLOSED",
              "Camera session demand ended while opening",
            );
          }
          if (this.foregroundEpoch !== epochAtStart && this.foregroundActive && !this.closed) {
            throw createCameraError(
              stage,
              "ERR_DEVICE_CAMERA_BACKGROUNDED",
              "Foreground epoch advanced while camera session was opening",
              { staleEpoch: true },
            );
          }
          throw createCameraError(
            stage,
            "ERR_DEVICE_CAMERA_BACKGROUNDED",
            "App entered background while camera session was opening",
          );
        }

        slot.desiredSessionId = actualId;
        slot.activeSessionId = actualId;
        slot.appliedDimension = desiredDim;
        slot.appliedFps = desiredFps;
        this.reconcileSlotConfig(slot);
        if (slot.subscribers.size > 0) {
          this.ensurePumpRunning(slot);
        }
        return actualId;
      })();

      openTask = launchedTask;
      slot.openingPromise = launchedTask;
      try {
        return await launchedTask;
      } catch (error) {
        if (
          isStaleEpochCameraError(error) &&
          !this.closed &&
          this.foregroundActive &&
          hasDemand(slot)
        ) {
          continue;
        }
        throw error;
      } finally {
        if (slot.openingPromise === launchedTask) {
          slot.openingPromise = undefined;
        }
      }
    }
  }

  private reconcileSlotConfig(slot: FacingSlot): void {
    if (!slot.activeSessionId || !this.port || this.closed || !this.foregroundActive) return;
    const nextDim = computeTargetDimension(slot);
    const nextFps = computeTargetFps(slot);
    if (nextDim === slot.appliedDimension && nextFps === slot.appliedFps) return;
    const currentSessionId = slot.activeSessionId;
    try {
      this.port.reconfigureSession(currentSessionId, nextDim, nextFps);
      slot.appliedDimension = nextDim;
      slot.appliedFps = nextFps;
      // Wake any sleeping pump interval if FPS increased
      slot.sleepAbort?.abort();
    } catch {
      if (slot.activeSessionId === currentSessionId) {
        slot.activeSessionId = undefined;
      }
      slot.sleepAbort?.abort();
      // 重配置失败会破坏原会话参数假设；清理会话后按当前订阅需求重新开流。
      if (slot.subscribers.size > 0 && !this.closed && this.foregroundActive) {
        void this.ensureSlotSession(slot, "vision.reconfigureRecover").catch(() => {});
      }
    }
  }

  private reconcileOrCloseSlot(slot: FacingSlot): void {
    if (slot.subscribers.size === 0) {
      slot.pumpToken += 1;
      slot.activePumpToken = null;
      slot.sleepAbort?.abort();
    }
    if (!hasDemand(slot)) {
      slot.desiredSessionId = undefined;
      if (slot.activeSessionId) {
        const sid = slot.activeSessionId;
        slot.activeSessionId = undefined;
        try {
          this.port?.closeSession(sid);
        } catch (error) { ignoreNativeCleanup("device-camera", error); }
      }
      return;
    }
    this.reconcileSlotConfig(slot);
  }

  private teardownActiveSessions(clearSubscribers: boolean): void {
    for (const facing of ["front", "back"] as const) {
      const slot = this.slots[facing];
      // 每次 teardown 都递增 pumpToken，旧 pump 即使刚从 await 返回也无法继续派发帧。
      slot.pumpToken += 1;
      slot.activePumpToken = null;
      slot.openingPromise = undefined;
      slot.sleepAbort?.abort();
      slot.oneshotHolders.clear();
      if (clearSubscribers) {
        for (const sub of slot.subscribers.values()) {
          sub.closed = true;
        }
        slot.subscribers.clear();
        slot.desiredSessionId = undefined;
      } else if (slot.subscribers.size === 0) {
        slot.desiredSessionId = undefined;
      }
      if (slot.activeSessionId) {
        const sid = slot.activeSessionId;
        slot.activeSessionId = undefined;
        try {
          this.port?.closeSession(sid);
        } catch (error) { ignoreNativeCleanup("device-camera", error); }
      }
    }
  }

  private resumeSubscribedSlots(): void {
    if (this.closed || !this.foregroundActive || !this.port) return;
    if (this.permissionStatus() !== "granted") return;
    for (const facing of ["front", "back"] as const) {
      const slot = this.slots[facing];
      // 回到前台只恢复仍有长期订阅者的镜头；一次性拍摄不应在后台被悄悄重新打开。
      if (slot.subscribers.size > 0 && !slot.activeSessionId && !slot.openingPromise) {
        void this.ensureSlotSession(slot, "vision.foregroundResume").catch(() => {});
      }
    }
  }

  private ensurePumpRunning(slot: FacingSlot): void {
    if (
      slot.activePumpToken !== null ||
      !slot.activeSessionId ||
      slot.subscribers.size === 0 ||
      this.closed ||
      !this.foregroundActive
    ) {
      return;
    }
    slot.pumpToken += 1;
    const token = slot.pumpToken;
    slot.activePumpToken = token;
    void this.runPumpLoop(slot, token).finally(() => {
      if (slot.activePumpToken === token) {
        slot.activePumpToken = null;
      }
      if (
        slot.activePumpToken === null &&
        slot.activeSessionId &&
        slot.subscribers.size > 0 &&
        !this.closed &&
        this.foregroundActive
      ) {
        this.ensurePumpRunning(slot);
      }
    });
  }

  private async runPumpLoop(slot: FacingSlot, token: number): Promise<void> {
    let lastSeq = 0;

    while (
      !this.closed &&
      this.foregroundActive &&
      slot.pumpToken === token &&
      slot.subscribers.size > 0 &&
      slot.activeSessionId &&
      this.port
    ) {
      const iterStart = Date.now();
      const sessionId = slot.activeSessionId;
      const port = this.port;
      const pumpDim = computeMaxSubscriberDimension(slot);
      const needsJpeg = [...slot.subscribers.values()].some(
        (sub) => !sub.closed && sub.includeJpeg,
      );

      if (!needsJpeg && port.captureFaces) {
        let rawFacesFrame: NativeDeviceCameraFacesFrame;
        try {
          rawFacesFrame = await port.captureFaces(sessionId, lastSeq);
        } catch (err) {
          if (this.closed || !this.foregroundActive || slot.pumpToken !== token) {
            break;
          }
          if (isTerminalPumpSessionError(err)) {
            if (slot.activeSessionId === sessionId) {
              slot.activeSessionId = undefined;
              try {
                port.closeSession(sessionId);
              } catch (error) { ignoreNativeCleanup("device-camera", error); }
            }
            break;
          }
          const retryAbort = new AbortController();
          slot.sleepAbort = retryAbort;
          await abortableSleep(60, retryAbort.signal);
          continue;
        }

        if (
          this.closed ||
          !this.foregroundActive ||
          slot.pumpToken !== token ||
          slot.subscribers.size === 0
        ) {
          break;
        }

        if (rawFacesFrame.seq > lastSeq) {
          lastSeq = rawFacesFrame.seq;
        }

        const now = Date.now();
        const facesPayload = toDeviceCameraFacesFrame(rawFacesFrame, slot.facing);

        for (const sub of [...slot.subscribers.values()]) {
          // 每个订阅者最多一帧在途；处理慢时丢新帧而不是积压，保证实时视角不因队列变旧。
          if (!shouldDispatchFrame(sub, now)) continue;
          sub.inFlight = true;
          sub.lastDispatchedAtMs = now;
          void (async () => {
            try {
              if (sub.closed || this.closed || !this.foregroundActive) return;
              await sub.onFrame(facesPayload);
            } catch {
              // Isolate per-plugin frame handler exceptions from the shared pump.
            } finally {
              sub.inFlight = false;
            }
          })();
        }

        const minIntervalMs = computePumpIntervalMs(slot);
        const elapsed = Date.now() - iterStart;
        if (elapsed < minIntervalMs && slot.pumpToken === token && slot.subscribers.size > 0) {
          const paceAbort = new AbortController();
          slot.sleepAbort = paceAbort;
          await abortableSleep(minIntervalMs - elapsed, paceAbort.signal);
        }
        continue;
      }

      let rawFrame: NativeDeviceCameraFrame;
      try {
        rawFrame = await port.captureFrame(sessionId, pumpDim, lastSeq);
      } catch (err) {
        if (this.closed || !this.foregroundActive || slot.pumpToken !== token) {
          break;
        }
        if (isTerminalPumpSessionError(err)) {
          if (slot.activeSessionId === sessionId) {
            slot.activeSessionId = undefined;
            try {
              port.closeSession(sessionId);
            } catch (error) { ignoreNativeCleanup("device-camera", error); }
          }
          break;
        }
        const retryAbort = new AbortController();
        slot.sleepAbort = retryAbort;
        await abortableSleep(60, retryAbort.signal);
        continue;
      }

      if (
        this.closed ||
        !this.foregroundActive ||
        slot.pumpToken !== token ||
        slot.subscribers.size === 0
      ) {
        break;
      }

      if (rawFrame.seq > lastSeq) {
        lastSeq = rawFrame.seq;
      }

      const now = Date.now();
      const normalizedFaces = normalizeDetectedFaces(rawFrame.faces);
      // 同一尺寸的缩略图只抓取一次，多订阅者共享同一 Promise，避免重复解码和拉流。
      const downscaledCache = new Map<DeviceCameraDimension, Promise<NativeDeviceCameraFrame>>();

      const resolveSubscriberPayload = (
        sub: SubscriberRecord,
      ): Promise<DeviceCameraFrame | DeviceCameraFacesFrame> => {
        if (!sub.includeJpeg) {
          return Promise.resolve(toDeviceCameraFacesFrame(rawFrame, slot.facing, normalizedFaces));
        }
        if (sub.maxDimension >= pumpDim) {
          return Promise.resolve(
            toDeviceCameraFrame(rawFrame, slot.facing, rawFrame.jpeg, normalizedFaces),
          );
        }
        let cached = downscaledCache.get(sub.maxDimension);
        if (!cached) {
          cached = port.captureFrame(sessionId, sub.maxDimension, 0);
          downscaledCache.set(sub.maxDimension, cached);
        }
        return cached.then((scaled) =>
          toDeviceCameraFrame(
            scaled,
            slot.facing,
            scaled.jpeg,
            scaled.faces !== undefined ? normalizeDetectedFaces(scaled.faces) : normalizedFaces,
          ),
        );
      };

      for (const sub of [...slot.subscribers.values()]) {
        if (!shouldDispatchFrame(sub, now)) continue;
        sub.inFlight = true;
        sub.lastDispatchedAtMs = now;
        void (async () => {
          try {
            const frame = await resolveSubscriberPayload(sub);
            if (sub.closed || this.closed || !this.foregroundActive) return;
            await sub.onFrame(frame);
          } catch {
            // Isolate per-plugin frame handler exceptions from the shared pump.
          } finally {
            sub.inFlight = false;
          }
        })();
      }

      const minIntervalMs = computePumpIntervalMs(slot);
      const elapsed = Date.now() - iterStart;
      if (elapsed < minIntervalMs && slot.pumpToken === token && slot.subscribers.size > 0) {
        const paceAbort = new AbortController();
        slot.sleepAbort = paceAbort;
        await abortableSleep(minIntervalMs - elapsed, paceAbort.signal);
      }
    }
  }
}
