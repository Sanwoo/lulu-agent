import { ignoreNativeCleanup } from "../../../capabilities/best-effort.js";
import type {
  DeviceCameraFrame,
  FaceLease,
  PluginContext,
  PluginDefinition,
  PluginFaceCapability,
  PluginFailure,
  PluginRuntime,
  PluginStorage,
} from "../../core/contracts.js";
import {
  PERSON_TRACKER_SERVICE_ID,
  type AcquirePersonTrackingOptions,
  type CapturedPersonPortrait,
  type CompanionTrackingStatus,
  type DetectedCameraFace,
  type PersonTrackerDispose,
  type PersonTrackerScopeLike,
  type PersonTrackerService,
  type PersonTrackingFrame,
  type PersonTrackingSubscription,
  type SmoothedPersonTarget,
  type VisionPersonTrackerCommand,
  type VisionPersonTrackerState,
} from "../../../../shared/plugin-public/vision.js";
import { visionPersonTrackerManifest } from "./manifest.js";
import { createStageError, formatStageMessage } from "../../../../shared/stage-error.js";

export { PERSON_TRACKER_SERVICE_ID, visionPersonTrackerManifest };
export type {
  AcquirePersonTrackingOptions,
  CapturedPersonPortrait,
  CompanionTrackingStatus,
  DetectedCameraFace,
  PersonTrackerService,
  PersonTrackingFrame,
  PersonTrackingSubscription,
  SmoothedPersonTarget,
  VisionPersonTrackerCommand,
  VisionPersonTrackerState,
};

export interface VisionPersonTrackerPluginOptions {
  readonly defaultSmoothingAlpha?: number;
  readonly defaultMaxFps?: number;
}

const DEFAULT_SMOOTHING_ALPHA = 0.45;
const DEFAULT_MAX_FPS = 6;
const MIN_SMOOTHING_ALPHA = 0.1;
const MAX_SMOOTHING_ALPHA = 1.0;
const MIN_TRACKER_FPS = 1;
const MAX_TRACKER_FPS = 15;
const TRACK_CONTINUITY_WINDOW_MS = 1500;
const FOLLOW_DEADZONE_X = 0.12;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function normalizeSmoothingAlpha(raw: unknown, fallback = DEFAULT_SMOOTHING_ALPHA): number {
  const parsed = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
  if (!Number.isFinite(parsed)) return clamp(fallback, MIN_SMOOTHING_ALPHA, MAX_SMOOTHING_ALPHA);
  return Math.round(clamp(parsed, MIN_SMOOTHING_ALPHA, MAX_SMOOTHING_ALPHA) * 100) / 100;
}

function normalizeMaxFps(raw: unknown, fallback = DEFAULT_MAX_FPS): number {
  const parsed = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
  if (!Number.isFinite(parsed)) return Math.round(clamp(fallback, MIN_TRACKER_FPS, MAX_TRACKER_FPS));
  return Math.round(clamp(parsed, MIN_TRACKER_FPS, MAX_TRACKER_FPS));
}

function normalizeMaxDimension(raw: number | undefined): 320 | 640 {
  return raw === 640 ? 640 : 320;
}

function sanitizeFaces(rawFaces: readonly DetectedCameraFace[] | undefined): DetectedCameraFace[] {
  if (!Array.isArray(rawFaces) || rawFaces.length === 0) return [];
  const valid: DetectedCameraFace[] = [];
  for (const item of rawFaces) {
    if (!item || typeof item !== "object") continue;
    if (
      !Number.isFinite(item.offsetX) ||
      !Number.isFinite(item.offsetY) ||
      !Number.isFinite(item.width) ||
      !Number.isFinite(item.height)
    ) {
      continue;
    }
    valid.push({
      trackId: Number.isFinite(item.trackId) ? Math.trunc(item.trackId) : 0,
      offsetX: clamp(item.offsetX, -1, 1),
      offsetY: clamp(item.offsetY, -1, 1),
      width: clamp(item.width, 0, 1),
      height: clamp(item.height, 0, 1),
      confidence: Number.isFinite(item.confidence) ? clamp(item.confidence, 0, 1) : 1,
    });
  }
  return valid;
}

/**
 * Base64 data URI for memory-only JPEG portrait thumbnails. 编码交给宿主 `btoa`：
 * 逐位拼接在 2 MB 上要 1056 ms，宿主 349 ms。分块 8 KB 是为了避开
 * `String.fromCharCode(...largeArray)` 在 QuickJS 的参数上限。
 */
export function encodeJpegDataUri(jpegBytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < jpegBytes.length; i += 8192) {
    binary += String.fromCharCode.apply(
      null,
      Array.from(jpegBytes.subarray(i, i + 8192)),
    );
  }
  return `data:image/jpeg;base64,${btoa(binary)}`;
}

/**
 * Selects the dominant foreground face by combining bounding-box area,
 * proximity to frame center, confidence, and `trackId` continuity.
 */
export function selectPrimaryFace(
  faces: readonly DetectedCameraFace[],
  previous: { readonly trackId: number; readonly offsetX: number; readonly offsetY: number } | null,
): DetectedCameraFace | null {
  if (faces.length === 0) return null;
  let best: DetectedCameraFace | null = null;
  let bestScore = -Infinity;

  for (const face of faces) {
    const area = Math.max(0.0004, face.width * face.height);
    const centerDist = Math.min(1, Math.hypot(face.offsetX, face.offsetY) / Math.SQRT2);
    const centerWeight = 1 - 0.35 * centerDist;
    const confidenceWeight = 0.5 + 0.5 * clamp(face.confidence, 0, 1);

    let continuityWeight = 1.0;
    if (previous) {
      if (face.trackId > 0 && face.trackId === previous.trackId) {
        continuityWeight = 1.35;
      } else if (
        face.trackId <= 0 &&
        Math.hypot(face.offsetX - previous.offsetX, face.offsetY - previous.offsetY) < 0.35
      ) {
        continuityWeight = 1.2;
      }
    }

    const score = area * centerWeight * confidenceWeight * continuityWeight;
    if (score > bestScore) {
      bestScore = score;
      best = face;
    }
  }

  return best;
}

/** 按 trackId 或短时间内的位置连续性判断是否仍是同一人；换人时直接重置，避免 EMA 把两张脸平均到一起。 */
export class EmaTargetFilter {
  private state: {
    trackId: number;
    offsetX: number;
    offsetY: number;
    width: number;
    height: number;
    updatedAtMs: number;
  } | null = null;

  update(
    faces: readonly DetectedCameraFace[],
    capturedAtMs: number,
    smoothingAlpha: number,
  ): SmoothedPersonTarget | null {
    const alpha = clamp(smoothingAlpha, MIN_SMOOTHING_ALPHA, MAX_SMOOTHING_ALPHA);
    const selected = selectPrimaryFace(faces, this.state);
    if (!selected) {
      this.state = null;
      return null;
    }

    const prev = this.state;
    // 只把 1.5 秒内的上一帧视为连续轨迹；间隔更久时重新起算，防止停顿后误吸附旧目标。
    const withinWindow =
      prev !== null &&
      capturedAtMs - prev.updatedAtMs <= TRACK_CONTINUITY_WINDOW_MS;
    const sameTrackedSubject =
      withinWindow &&
      ((selected.trackId > 0 && selected.trackId === prev.trackId) ||
        (selected.trackId <= 0 &&
          prev.trackId <= 0 &&
          Math.hypot(selected.offsetX - prev.offsetX, selected.offsetY - prev.offsetY) < 0.65));

    if (!sameTrackedSubject || !prev) {
      // 首次出现或主体切换时采用原始坐标，不从旧目标插值，保证换人响应立即生效。
      this.state = {
        trackId: selected.trackId,
        offsetX: selected.offsetX,
        offsetY: selected.offsetY,
        width: selected.width,
        height: selected.height,
        updatedAtMs: capturedAtMs,
      };
    } else {
      // alpha 只决定追随速度，不依赖帧率；调用方按 capturedAtMs 提供稳定的检测时间戳。
      this.state = {
        trackId: selected.trackId,
        offsetX: prev.offsetX + alpha * (selected.offsetX - prev.offsetX),
        offsetY: prev.offsetY + alpha * (selected.offsetY - prev.offsetY),
        width: prev.width + alpha * (selected.width - prev.width),
        height: prev.height + alpha * (selected.height - prev.height),
        updatedAtMs: capturedAtMs,
      };
    }

    return {
      trackId: selected.trackId,
      offsetX: Math.round(this.state.offsetX * 10000) / 10000,
      offsetY: Math.round(this.state.offsetY * 10000) / 10000,
      width: Math.round(this.state.width * 10000) / 10000,
      height: Math.round(this.state.height * 10000) / 10000,
      confidence: selected.confidence,
      rawOffsetX: selected.offsetX,
      rawOffsetY: selected.offsetY,
    };
  }

  reset(): void {
    this.state = null;
  }
}

function extractFailure(
  error: unknown,
  fallbackStage: string,
  fallbackCode: string,
): PluginFailure {
  if (error && typeof error === "object") {
    const rawStage = (error as { stage?: unknown }).stage;
    const rawCode = (error as { code?: unknown }).code;
    const rawReason = (error as { reason?: unknown }).reason;
    const message = error instanceof Error ? error.message : String(error);
    return {
      stage: typeof rawStage === "string" && rawStage.length > 0 ? rawStage : fallbackStage,
      code:
        typeof rawCode === "string" || typeof rawCode === "number" ? rawCode : fallbackCode,
      reason: typeof rawReason === "string" && rawReason.length > 0 ? rawReason : message,
    };
  }
  return {
    stage: fallbackStage,
    code: fallbackCode,
    reason: String(error),
  };
}

function formatFailureMessage(failure: PluginFailure): string {
  return formatStageMessage(failure);
}

function createStructuredError(failure: PluginFailure, cause?: unknown): Error {
  return createStageError(failure, cause === undefined ? {} : { cause });
}

interface ConsumerRecord {
  readonly id: number;
  readonly maxFps: number;
  readonly maxDimension: 320 | 640;
  readonly smoothingAlpha: number | undefined;
  readonly filter: EmaTargetFilter;
  readonly listener: (frame: PersonTrackingFrame) => void;
  released: boolean;
}

interface ActiveStreamRecord {
  readonly previewSessionId: string;
  readonly maxFps: number;
  readonly maxDimension: 320 | 640;
  readonly close: () => void;
}

interface CompanionTelemetrySnapshot {
  readonly trackingStatus: CompanionTrackingStatus;
}

interface CompanionGazeHost {
  readonly scope: PluginContext<VisionPersonTrackerState>["scope"];
  readonly getFaceCap: () => PluginFaceCapability | undefined;
  readonly shouldEngage: () => boolean;
  readonly isYieldedToConsumer: () => boolean;
  readonly onUnexpectedFailure: (failure: PluginFailure) => void;
  readonly onTelemetry: (telemetry: CompanionTelemetrySnapshot) => void;
}

/**
 * Coordinates background ambient gaze while yielding the face lease to a
 * foreground consumer plugin (e.g. a tabletop game host).
 */
function createCompanionGazeController(host: CompanionGazeHost) {
  let faceLease: FaceLease | null = null;
  let disposed = false;
  let trackingStatus: CompanionTrackingStatus = "idle";

  const computeStatusSnapshot = (): CompanionTelemetrySnapshot => {
    if (host.isYieldedToConsumer()) {
      return { trackingStatus: "yielded_to_consumer" };
    }
    if (!host.shouldEngage()) {
      return { trackingStatus: "idle" };
    }
    return { trackingStatus };
  };

  const publishTelemetry = () => {
    host.onTelemetry(computeStatusSnapshot());
  };

  const releaseFace = () => {
    const activeFace = faceLease;
    faceLease = null;
    if (!activeFace) return;
    try {
      activeFace.setGaze(null);
      activeFace.release();
    } catch (error) { ignoreNativeCleanup("vision-person-tracker", error); }
  };

  const releaseAll = () => {
    releaseFace();
    trackingStatus = host.isYieldedToConsumer() ? "yielded_to_consumer" : "idle";
    publishTelemetry();
  };

  const ensureFaceLease = () => {
    if (faceLease || !host.shouldEngage()) return;
    const faceCap = host.getFaceCap();
    if (!faceCap) return;
    try {
      // 伴侣只申请 background_ambient；前台舞台或消费者持有更高优先级 lease 时不会被抢占。
      faceLease = faceCap.acquireLease("background_ambient", host.scope);
    } catch (error) {
      host.onUnexpectedFailure(
        extractFailure(error, "vision.tracker.companion_face", "ERR_COMPANION_FACE_FAILED"),
      );
    }
  };

  const reconcile = () => {
    if (disposed) return;
    if (!host.shouldEngage()) {
      releaseAll();
      return;
    }
    ensureFaceLease();
    if (trackingStatus === "idle" || trackingStatus === "yielded_to_consumer") {
      trackingStatus = "searching";
    }
    publishTelemetry();
  };

  const init = () => {
    disposed = false;
  };

  const applyFrame = (target: SmoothedPersonTarget | null) => {
    if (disposed) return;
    reconcile();
    if (!host.shouldEngage()) return;

    if (!target) {
      faceLease?.setGaze(null);
      trackingStatus = "searching";
      publishTelemetry();
      return;
    }

    faceLease?.setGaze({
      x: clamp(-target.offsetX * 0.75, -1, 1),
      y: clamp(target.offsetY * 0.6, -1, 1),
    });

    // 中央死区避免人物轻微移动就持续驱动眼球，减少视觉抖动。
    const inDeadzone = Math.abs(target.offsetX) <= FOLLOW_DEADZONE_X;
    trackingStatus = inDeadzone ? "centered" : "searching";

    publishTelemetry();
  };

  const dispose = () => {
    disposed = true;
    releaseAll();
  };

  return {
    init,
    reconcile,
    applyFrame,
    snapshot: computeStatusSnapshot,
    dispose,
  };
}

function readStoredSettings(
  storage: PluginStorage,
  options: VisionPersonTrackerPluginOptions,
): { smoothingAlpha: number; maxFps: number; companionFollowEnabled: boolean } {
  return {
    smoothingAlpha: normalizeSmoothingAlpha(
      storage.get("smoothingAlpha"),
      options.defaultSmoothingAlpha ?? DEFAULT_SMOOTHING_ALPHA,
    ),
    maxFps: normalizeMaxFps(
      storage.get("maxFps"),
      options.defaultMaxFps ?? DEFAULT_MAX_FPS,
    ),
    companionFollowEnabled: Boolean(storage.get("companionFollowEnabled")),
  };
}

export function visionPersonTrackerDefinition(
  options: VisionPersonTrackerPluginOptions = {},
): PluginDefinition<VisionPersonTrackerState, VisionPersonTrackerCommand> {
  return {
    manifest: visionPersonTrackerManifest,

    initialState(storage): VisionPersonTrackerState {
      const settings = readStoredSettings(storage, options);
      return {
        permission: "undetermined",
        streaming: false,
        activeSubscribers: 0,
        previewSessionId: null,
        calibrationPreviewOpen: false,
        companionFollowEnabled: settings.companionFollowEnabled,
        trackingStatus: "idle",
        smoothingAlpha: settings.smoothingAlpha,
        maxFps: settings.maxFps,
        faceCount: 0,
        primaryTarget: null,
        lastFrameAtMs: null,
        lastPortrait: null,
        lastError: null,
      };
    },

    create(
      ctx: PluginContext<VisionPersonTrackerState>,
    ): PluginRuntime<VisionPersonTrackerCommand> {
      const consumers = new Map<number, ConsumerRecord>();
      const primaryFilter = new EmaTargetFilter();
      let nextConsumerId = 1;
      let calibrationOpen = false;
      let companionFollowEnabled = Boolean(ctx.storage.get("companionFollowEnabled"));
      let activeStream: ActiveStreamRecord | null = null;
      let reconcileInFlight: Promise<ActiveStreamRecord | null> | null = null;
      let latestFrameSnapshot: PersonTrackingFrame | null = null;
      let stopped = false;
      type FailureSource = "camera" | "command";
      let activeFailureSource: FailureSource | null = null;

      const requireVision = (stage: string) => {
        if (!ctx.vision) {
          throw createStructuredError({
            stage,
            code: "ERR_VISION_CAPABILITY_MISSING",
            reason: "Host did not inject front-camera vision capability",
          });
        }
        return ctx.vision;
      };

      const syncSnapshotState = (patch: Partial<VisionPersonTrackerState> = {}) => {
        const perm = ctx.vision ? ctx.vision.permissionStatus() : "unavailable";
        ctx.setState((prev) => ({
          ...prev,
          permission: perm,
          streaming: activeStream !== null,
          activeSubscribers: consumers.size,
          previewSessionId: activeStream?.previewSessionId ?? null,
          calibrationPreviewOpen: calibrationOpen,
          companionFollowEnabled,
          ...patch,
        }));
      };

      const applyFailure = (
        source: FailureSource,
        error: unknown,
        fallbackStage: string,
        fallbackCode: string,
      ): PluginFailure => {
        const failure = extractFailure(error, fallbackStage, fallbackCode);
        activeFailureSource = source;
        ctx.setLastError(failure);
        syncSnapshotState({ lastError: formatFailureMessage(failure) });
        return failure;
      };

      const recordFailure = (
        error: unknown,
        fallbackStage: string,
        fallbackCode: string,
        source: FailureSource = "command",
      ): never => {
        const failure = applyFailure(source, error, fallbackStage, fallbackCode);
        throw createStructuredError(failure, error);
      };

      // 相机帧与命令错误分开清理，避免正常画面持续刷新时掩盖仍未解决的用户操作失败。
      const clearError = (source?: FailureSource) => {
        if (source !== undefined && activeFailureSource !== source) {
          return;
        }
        if (activeFailureSource === null && !ctx.getLastError() && !ctx.getState().lastError) {
          return;
        }
        activeFailureSource = null;
        ctx.setLastError(undefined);
        syncSnapshotState({ lastError: null });
      };

      const companion = createCompanionGazeController({
        scope: ctx.scope,
        getFaceCap: () => ctx.face,
        // 没有消费方时才由伴侣接管视线；一旦有前台消费者，必须让出表情控制权。
        shouldEngage: () =>
          !stopped &&
          consumers.size === 0 &&
          (calibrationOpen || companionFollowEnabled),
        isYieldedToConsumer: () => !stopped && consumers.size > 0,
        onUnexpectedFailure: (failure) => {
          applyFailure(
            "command",
            failure,
            failure.stage,
            String(failure.code ?? "ERR_COMPANION_FACE_FAILED"),
          );
        },
        onTelemetry: (telemetry) => {
          syncSnapshotState(telemetry);
        },
      });

      const desiredStreamParameters = (): {
        needed: boolean;
        maxFps: number;
        maxDimension: 320 | 640;
      } => {
        if (
          stopped ||
          (consumers.size === 0 && !calibrationOpen && !companionFollowEnabled)
        ) {
          return {
            needed: false,
            maxFps: ctx.getState().maxFps,
            maxDimension: 320,
          };
        }
        const st = ctx.getState();
        // 默认跟踪流保持最低功耗；校准预览提高分辨率，伴侣跟随或消费者按需抬升参数。
        let maxFps =
          calibrationOpen || companionFollowEnabled ? st.maxFps : MIN_TRACKER_FPS;
        let maxDimension: 320 | 640 = calibrationOpen ? 640 : 320;
        // 多个消费者共享一路硬件流，但取各自 FPS/尺寸需求的上界，避免重复打开摄像头。
        for (const consumer of consumers.values()) {
          if (consumer.maxFps > maxFps) maxFps = consumer.maxFps;
          if (consumer.maxDimension === 640) maxDimension = 640;
        }
        return {
          needed: true,
          maxFps: normalizeMaxFps(maxFps, st.maxFps),
          maxDimension,
        };
      };

      const closeActiveStreamSync = () => {
        const current = activeStream;
        activeStream = null;
        // 关闭前先清空过滤器与最近帧，防止旧流的迟到帧继续沿用上一人物的轨迹。
        primaryFilter.reset();
        latestFrameSnapshot = null;
        if (current) {
          try {
            current.close();
          } catch (error) { ignoreNativeCleanup("vision-person-tracker", error); }
        }
        companion.reconcile();
        const telemetry = companion.snapshot();
        syncSnapshotState({
          streaming: false,
          previewSessionId: null,
          faceCount: 0,
          primaryTarget: null,
          ...telemetry,
        });
      };

      const handleIncomingCameraFrame = (rawFrame: DeviceCameraFrame) => {
        if (
          stopped ||
          (consumers.size === 0 && !calibrationOpen && !companionFollowEnabled)
        ) {
          return;
        }
        const faces = sanitizeFaces(
          (rawFrame as { readonly faces?: readonly DetectedCameraFace[] }).faces,
        );
        const pluginAlpha = ctx.getState().smoothingAlpha;
        const primaryTarget = primaryFilter.update(
          faces,
          rawFrame.capturedAtMs,
          pluginAlpha,
        );
        const trackingFrame: PersonTrackingFrame = {
          capturedAtMs: rawFrame.capturedAtMs,
          width: rawFrame.width,
          height: rawFrame.height,
          faceCount: faces.length,
          primaryTarget,
          faces,
        };
        latestFrameSnapshot = trackingFrame;
        // 收到正常相机帧时同时清掉相机与命令错误，避免旧报错在流恢复后继续滞留。
        clearError("camera");
        clearError("command");
        syncSnapshotState({
          faceCount: faces.length,
          primaryTarget,
          lastFrameAtMs: rawFrame.capturedAtMs,
        });

        if (consumers.size === 0 && (calibrationOpen || companionFollowEnabled)) {
          companion.applyFrame(primaryTarget);
        }

        for (const consumer of [...consumers.values()]) {
          if (consumer.released) continue;
          // 每个消费者可覆写平滑参数；共享帧保持不变，只投影出该消费者自己的 primaryTarget。
          const consumerAlpha =
            consumer.smoothingAlpha !== undefined ? consumer.smoothingAlpha : pluginAlpha;
          const consumerTarget = consumer.filter.update(
            faces,
            rawFrame.capturedAtMs,
            consumerAlpha,
          );
          const projectedFrame: PersonTrackingFrame =
            consumerAlpha === pluginAlpha
              ? trackingFrame
              : {
                  ...trackingFrame,
                  primaryTarget: consumerTarget,
                };
          try {
            consumer.listener(projectedFrame);
          } catch (error) { ignoreNativeCleanup("vision-person-tracker", error); }
        }
      };

      const ensurePermissionReady = async (stage: string): Promise<void> => {
        const vision = requireVision(stage);
        let perm = vision.permissionStatus();
        if (perm === "undetermined") {
          perm = await vision.requestPermission();
          syncSnapshotState({ permission: perm });
        }
        if (perm === "denied") {
          throw createStructuredError({
            stage,
            code: "ERR_CAMERA_PERMISSION_DENIED",
            reason: "Camera permission is denied by OS settings",
          });
        }
        if (perm !== "granted") {
          throw createStructuredError({
            stage,
            code: "ERR_DEVICE_CAMERA_UNAVAILABLE",
            reason: `Front camera permission is ${perm}`,
          });
        }
      };

      const reconcileStream = (): Promise<ActiveStreamRecord | null> => {
        const desired = desiredStreamParameters();
        if (!desired.needed) {
          closeActiveStreamSync();
          if (!reconcileInFlight) {
            return Promise.resolve(null);
          }
        }

        const run = async (): Promise<ActiveStreamRecord | null> => {
          while (true) {
            const target = desiredStreamParameters();
            if (!target.needed) {
              closeActiveStreamSync();
              return null;
            }
            if (
              activeStream &&
              activeStream.maxFps === target.maxFps &&
              activeStream.maxDimension === target.maxDimension
            ) {
              syncSnapshotState();
              return activeStream;
            }

            await ensurePermissionReady("vision.tracker.subscribe");
            const vision = requireVision("vision.tracker.subscribe");
            const nextSub = await vision.subscribeFrames(
              {
                facing: "front",
                maxDimension: target.maxDimension,
                maxFps: target.maxFps,
              },
              handleIncomingCameraFrame,
            );

            // Re-check after async open in case all holders disposed while awaiting
            // 异步打开期间需求可能已变化或归零；不满足时立即关闭刚拿到的原生会话并重试。
            const postOpenTarget = desiredStreamParameters();
            if (!postOpenTarget.needed) {
              try {
                nextSub.close();
              } catch (error) { ignoreNativeCleanup("vision-person-tracker", error); }
              closeActiveStreamSync();
              return null;
            }

            const previous = activeStream;
            activeStream = {
              previewSessionId: nextSub.previewSessionId,
              maxFps: target.maxFps,
              maxDimension: target.maxDimension,
              close: () => nextSub.close(),
            };
            if (previous) {
              // 先让新会话接管帧回调，再关闭旧会话，避免切换窗口出现无流可用。
              try {
                previous.close();
              } catch (error) { ignoreNativeCleanup("vision-person-tracker", error); }
            }
            clearError("camera");
            clearError("command");
            syncSnapshotState();

            if (
              activeStream.maxFps === postOpenTarget.maxFps &&
              activeStream.maxDimension === postOpenTarget.maxDimension
            ) {
              return activeStream;
            }
            // 打开期间需求又变了：继续循环，用最新参数重开，直到当前流与需求一致。
          }
        };

        const chained = (reconcileInFlight ?? Promise.resolve(null)).then(
          () => run(),
          () => run(),
        );
        // 串行化所有 reconcile：硬件订阅/切换不能并发，后一次会基于前一次完成后的需求重新计算。
        const tracked = chained.finally(() => {
          if (reconcileInFlight === tracked) {
            reconcileInFlight = null;
          }
        });
        reconcileInFlight = tracked;
        return tracked;
      };

      const service: PersonTrackerService = {
        permissionStatus() {
          return ctx.vision ? ctx.vision.permissionStatus() : "unavailable";
        },

        async requestPermission() {
          try {
            const vision = requireVision("vision.tracker.permission");
            const perm = await vision.requestPermission();
            if (perm === "granted") {
              clearError("camera");
              clearError("command");
            }
            syncSnapshotState({ permission: perm });
            return perm;
          } catch (error) {
            return recordFailure(
              error,
              "vision.tracker.permission",
              "ERR_CAMERA_PERMISSION_REQUEST_FAILED",
            );
          }
        },

        isStreaming() {
          return activeStream !== null;
        },

        latestFrame() {
          return latestFrameSnapshot;
        },

        async acquireTracking(
          trackOptions: AcquirePersonTrackingOptions,
          listener: (frame: PersonTrackingFrame) => void,
          callerScope?: PersonTrackerScopeLike,
        ): Promise<PersonTrackingSubscription> {
          if (stopped) {
            throw createStructuredError({
              stage: "vision.tracker.acquire",
              code: "ERR_TRACKER_STOPPED",
              reason: "vision-person-tracker plugin is stopped",
            });
          }
          if (callerScope && !callerScope.active) {
            throw createStructuredError({
              stage: "vision.tracker.acquire",
              code: "ERR_TRACKER_SCOPE_DISPOSED",
              reason: `Caller EffectScope "${callerScope.id}" is already disposed`,
            });
          }

          const st = ctx.getState();
          const consumerId = nextConsumerId++;
          const record: ConsumerRecord = {
            id: consumerId,
            maxFps: normalizeMaxFps(trackOptions.maxFps, st.maxFps),
            maxDimension: normalizeMaxDimension(trackOptions.maxDimension),
            smoothingAlpha:
              trackOptions.smoothingAlpha !== undefined
                ? normalizeSmoothingAlpha(trackOptions.smoothingAlpha, st.smoothingAlpha)
                : undefined,
            filter: new EmaTargetFilter(),
            listener,
            released: false,
          };

          let detachScopeCleanup: PersonTrackerDispose | null = null;
          const release: PersonTrackerDispose = () => {
            if (record.released) return;
            record.released = true;
            record.filter.reset();
            consumers.delete(consumerId);
            if (detachScopeCleanup) {
              const fn = detachScopeCleanup;
              detachScopeCleanup = null;
              try {
                void fn();
              } catch (error) { ignoreNativeCleanup("vision-person-tracker", error); }
            }
            if (consumers.size === 0 && !calibrationOpen && !companionFollowEnabled) {
              // 最后一个需求方退出时立即关流；若切换正在进行，则等 reconcile 完成后再收尾。
              closeActiveStreamSync();
              if (reconcileInFlight) {
                return reconcileStream().then(
                  () => {},
                  () => {},
                );
              }
              return;
            }
            companion.reconcile();
            return reconcileStream().then(
              () => {},
              () => {},
            );
          };

          if (callerScope) {
            detachScopeCleanup = callerScope.onDispose(() => release());
          }

          consumers.set(consumerId, record);
          companion.reconcile();
          syncSnapshotState();

          try {
            const opened = await reconcileStream();
            if (record.released || !opened) {
              // 等待开流期间调用方可能已释放；晚到订阅按未获取处理，并回收刚建立的消费记录。
              release();
              return {
                previewSessionId: "",
                release,
              };
            }
            return {
              previewSessionId: opened.previewSessionId,
              release,
            };
          } catch (error) {
            release();
            return recordFailure(
              error,
              "vision.tracker.acquire",
              "ERR_TRACKER_STREAM_OPEN_FAILED",
            );
          }
        },

        async capturePortrait(portraitOptions) {
          if (stopped) {
            throw createStructuredError({
              stage: "vision.tracker.portrait",
              code: "ERR_TRACKER_STOPPED",
              reason: "vision-person-tracker plugin is stopped",
            });
          }
          try {
            await ensurePermissionReady("vision.tracker.portrait");
            const vision = requireVision("vision.tracker.portrait");
            const maxDimension = normalizeMaxDimension(portraitOptions?.maxDimension);
            const raw = await vision.captureFrame({
              facing: "front",
              maxDimension,
            });
            const faces = sanitizeFaces(
              (raw as { readonly faces?: readonly DetectedCameraFace[] }).faces,
            );
            // 单帧采样可能没有同步返回人脸；此时沿用最近一次有效目标，避免人像元数据突然丢失。
            const target =
              faces.length > 0
                ? primaryFilter.update(
                    faces,
                    raw.capturedAtMs,
                    ctx.getState().smoothingAlpha,
                  )
                : latestFrameSnapshot?.primaryTarget ?? null;
            const portrait: CapturedPersonPortrait = {
              dataUri: encodeJpegDataUri(raw.jpeg),
              width: raw.width,
              height: raw.height,
              primaryTarget: target,
              capturedAtMs: raw.capturedAtMs,
            };
            clearError("command");
            syncSnapshotState({ lastPortrait: portrait });
            return portrait;
          } catch (error) {
            return recordFailure(
              error,
              "vision.tracker.portrait",
              "ERR_PORTRAIT_CAPTURE_FAILED",
            );
          }
        },
      };

      const applySettingsUpdate = async (input: {
        smoothingAlpha?: unknown;
        maxFps?: unknown;
      }) => {
        const current = ctx.getState();
        const nextAlpha =
          input.smoothingAlpha !== undefined
            ? normalizeSmoothingAlpha(input.smoothingAlpha, current.smoothingAlpha)
            : current.smoothingAlpha;
        const nextFps =
          input.maxFps !== undefined
            ? normalizeMaxFps(input.maxFps, current.maxFps)
            : current.maxFps;

        ctx.storage.set("smoothingAlpha", nextAlpha);
        ctx.storage.set("maxFps", nextFps);
        syncSnapshotState({
          smoothingAlpha: nextAlpha,
          maxFps: nextFps,
        });

        try {
          if (activeStream !== null) {
            await reconcileStream();
          }
          clearError("command");
        } catch (error) {
          if (stopped) {
            const failure = extractFailure(
              error,
              "vision.tracker.settings",
              "ERR_SETTINGS_UPDATE_FAILED",
            );
            throw createStructuredError(failure, error);
          }
          return recordFailure(
            error,
            "vision.tracker.settings",
            "ERR_SETTINGS_UPDATE_FAILED",
          );
        }
      };

      return {
        async start() {
          stopped = false;
          calibrationOpen = false;
          activeFailureSource = null;
          companionFollowEnabled = Boolean(ctx.storage.get("companionFollowEnabled"));
          consumers.clear();
          primaryFilter.reset();
          latestFrameSnapshot = null;
          companion.init();

          ctx.scope.onDispose(() => {
            // plugin scope 销毁后不可恢复；订阅、face lease 与原生流都必须在这里完成最终回收。
            stopped = true;
            calibrationOpen = false;
            activeFailureSource = null;
            for (const c of consumers.values()) {
              c.released = true;
              c.filter.reset();
            }
            consumers.clear();
            companion.dispose();
            closeActiveStreamSync();
            syncSnapshotState({ lastPortrait: null });
          });

          ctx.services.provide(PERSON_TRACKER_SERVICE_ID, service, ctx.scope);
          syncSnapshotState({
            streaming: false,
            activeSubscribers: 0,
            previewSessionId: null,
            calibrationPreviewOpen: false,
            companionFollowEnabled,
            trackingStatus: "idle",
            faceCount: 0,
            primaryTarget: null,
            lastPortrait: null,
            lastError: null,
          });

          if (companionFollowEnabled) {
            // 伴侣跟随是持久化偏好；后台恢复失败只记录错误，不阻止插件继续提供服务。
            companion.reconcile();
            void reconcileStream().catch((error) => {
              if (stopped) return;
              applyFailure(
                "camera",
                error,
                "vision.tracker.startup",
                "ERR_COMPANION_START_FAILED",
              );
            });
          }
        },

        async stop() {
          stopped = true;
          calibrationOpen = false;
          activeFailureSource = null;
          for (const c of consumers.values()) {
            c.released = true;
            c.filter.reset();
          }
          consumers.clear();
          companion.dispose();
          closeActiveStreamSync();
          syncSnapshotState({ lastPortrait: null });
        },

        async configure(values) {
          await applySettingsUpdate({
            smoothingAlpha: values.smoothingAlpha,
            maxFps: values.maxFps,
          });
        },

        async handleCommand(command) {
          switch (command.type) {
            case "request_permission": {
              const permission = await service.requestPermission();
              return { permission };
            }
            case "set_calibration_preview": {
              calibrationOpen = Boolean(command.open);
              companion.reconcile();
              syncSnapshotState({ calibrationPreviewOpen: calibrationOpen });
              if (!calibrationOpen && !companionFollowEnabled && consumers.size === 0) {
                closeActiveStreamSync();
                if (reconcileInFlight) {
                  await reconcileStream().catch(() => {});
                }
                return { streaming: false, previewSessionId: null };
              }
              try {
                const opened = await reconcileStream();
                return {
                  streaming: opened !== null,
                  previewSessionId: opened?.previewSessionId ?? null,
                };
              } catch (error) {
                if (stopped) {
                  const failure = extractFailure(
                    error,
                    "vision.tracker.calibration",
                    "ERR_CALIBRATION_PREVIEW_FAILED",
                  );
                  throw createStructuredError(failure, error);
                }
                calibrationOpen = false;
                companion.reconcile();
                syncSnapshotState({ calibrationPreviewOpen: false });
                return recordFailure(
                  error,
                  "vision.tracker.calibration",
                  "ERR_CALIBRATION_PREVIEW_FAILED",
                  "camera",
                );
              }
            }
            case "set_companion_follow": {
              const previous = companionFollowEnabled;
              companionFollowEnabled = Boolean(command.enabled);
              ctx.storage.set("companionFollowEnabled", companionFollowEnabled);
              companion.reconcile();
              syncSnapshotState({ companionFollowEnabled });
              if (!companionFollowEnabled && !calibrationOpen && consumers.size === 0) {
                closeActiveStreamSync();
                if (reconcileInFlight) {
                  await reconcileStream().catch(() => {});
                }
                return {
                  companionFollowEnabled: false,
                  streaming: false,
                  previewSessionId: null,
                };
              }
              try {
                const opened = await reconcileStream();
                return {
                  companionFollowEnabled,
                  streaming: opened !== null,
                  previewSessionId: opened?.previewSessionId ?? null,
                };
              } catch (error) {
                if (stopped) {
                  const failure = extractFailure(
                    error,
                    "vision.tracker.companion_follow",
                    "ERR_COMPANION_FOLLOW_FAILED",
                  );
                  throw createStructuredError(failure, error);
                }
                // 开流失败时回滚内存与持久化偏好，避免下次启动重复尝试同一无效配置。
                companionFollowEnabled = previous;
                ctx.storage.set("companionFollowEnabled", previous);
                companion.reconcile();
                syncSnapshotState({ companionFollowEnabled: previous });
                return recordFailure(
                  error,
                  "vision.tracker.companion_follow",
                  "ERR_COMPANION_FOLLOW_FAILED",
                  "camera",
                );
              }
            }
            case "capture_portrait": {
              return service.capturePortrait({ maxDimension: 320 });
            }
            case "update_settings": {
              await applySettingsUpdate({
                smoothingAlpha: command.smoothingAlpha,
                maxFps: command.maxFps,
              });
              return {
                smoothingAlpha: ctx.getState().smoothingAlpha,
                maxFps: ctx.getState().maxFps,
              };
            }
          }
        },
      };
    },
  };
}
