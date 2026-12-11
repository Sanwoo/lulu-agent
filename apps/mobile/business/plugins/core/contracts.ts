import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { FaceExpression } from "@lulu/runtime/face";
import type { NativeDeviceMotionSample } from "../../../shared/plugin-api/index.js";
export type {
  NativeCroppedPortrait,
  NativeDeviceCameraFacesFrame,
  NativeDeviceMotionPort,
  NativeDeviceMotionSample,
  MotionBrokerAttachOptions,
} from "../../../shared/plugin-api/index.js";
import {
  HOST_PLUGIN_API_VERSION,
  PLUGIN_CATEGORIES,
  PLUGIN_PERMISSIONS,
  type AiTurnDraft,
  type CliReceipt,
  type DetectedCameraFace,
  type FaceStagePosture,
  type LanHttpRequest,
  type LanHttpResponse,
  type LanRoomSession,
  type LocalizedText,
  type NativeLanHttpRequest,
  type NativeLanRoomInfo,
  type NativeLanRoomPort,
  type PluginAuthSnapshot,
  type PluginCategory,
  type PluginDependencyStatus,
  type PluginEvent,
  type PluginFailure,
  type PluginLifecycleState,
  type PluginManifest,
  type PluginPermission,
  type PluginServiceDependency,
  type PluginServiceDescriptor,
  type PluginServiceId,
  type PluginSnapshot,
  type PluginStagePresentation,
  type PluginStageCapsuleSurface,
  type PluginStageDrawerSurface,
  type PluginStageHostChrome,
  type PluginStageSlot,
  type PluginStageSurfaces,
  type PluginVoiceTool,
  type ResumableStageView,
  type StageDrawerDetent,
  type ToolCallBailResult,
  type UserTurnBailResult,
} from "../../../shared/plugin-api/index.js";

export {
  HOST_PLUGIN_API_VERSION,
  PLUGIN_CATEGORIES,
  PLUGIN_PERMISSIONS,
  type AiTurnDraft,
  type CliReceipt,
  type DetectedCameraFace,
  type FaceStagePosture,
  type LanHttpRequest,
  type LanHttpResponse,
  type LanRoomSession,
  type LocalizedText,
  type NativeLanHttpRequest,
  type NativeLanRoomInfo,
  type NativeLanRoomPort,
  type PluginAuthSnapshot,
  type PluginCategory,
  type PluginDependencyStatus,
  type PluginEvent,
  type PluginFailure,
  type PluginLifecycleState,
  type PluginManifest,
  type PluginPermission,
  type PluginServiceDependency,
  type PluginServiceDescriptor,
  type PluginServiceId,
  type PluginSnapshot,
  type PluginStagePresentation,
  type PluginStageCapsuleSurface,
  type PluginStageDrawerSurface,
  type PluginStageHostChrome,
  type PluginStageSlot,
  type PluginStageSurfaces,
  type PluginVoiceTool,
  type ResumableStageView,
  type StageDrawerDetent,
  type ToolCallBailResult,
  type UserTurnBailResult,
};

export type Dispose = () => void | Promise<void>;

/** scope 是插件资源回收的唯一边界：关闭时先子后父、同一层按注册逆序执行，且 dispose 幂等。 */
export interface EffectScope {
  readonly id: string;
  readonly active: boolean;
  onDispose(cleanup: Dispose): Dispose;
  fork(label?: string): EffectScope;
  dispose(): Promise<void>;
}

/** provide 在 scope 结束时自动撤销；get 只返回仍在线且满足版本范围的稳定代理，whenAvailable 可等待服务重新上线。 */
export interface PluginServiceRegistry {
  provide<TService extends object>(
    serviceId: PluginServiceId,
    implementation: TService,
    scope?: EffectScope,
  ): Dispose;
  get<TService extends object>(serviceId: PluginServiceId): TService;
  whenAvailable<TService extends object>(
    serviceId: PluginServiceId,
    callback: (service: TService, depScope: EffectScope) => void | Promise<void>,
    scope?: EffectScope,
  ): Dispose;
}

export interface PluginStorage {
  get<T = unknown>(key: string): T | undefined;
  set<T = unknown>(key: string, value: T): void;
  delete(key: string): void;
  entries(): Record<string, unknown>;
}

export interface PluginTaskContext {
  taskId: string;
  // 工具只能在此工作区内读写；审批模式和调度来源由宿主传入，插件不能自行放宽。
  workspaceRoot: string;
  approvalMode: "ask" | "local_auto" | "yolo";
  commandTimeoutMs: number;
  scheduleExecutionPolicy?: "check_only" | "authorized_action";
}

/** 恢复入口只保存轻量展示信息；真正恢复必须重新调用 onResume，不能假设旧运行时仍存活。 */
export interface ResumableStageSessionInput {
  readonly title: string;
  readonly subtitle?: string;
  readonly badgeText?: string;
  readonly onResume: () => Promise<void> | void;
}

export interface PluginStageCapability {
  // 每次调用压入一层 presentation，scope 结束或返回的 Dispose 被调用时移除并回落到下层。
  usePresentation(presentation: PluginStagePresentation, scope?: EffectScope): Dispose;
  currentPresentation(): PluginStagePresentation | null;
  onHostExit(listener: () => void, scope?: EffectScope): Dispose;
  setResumableSession(session: ResumableStageSessionInput | null): void;
}

export type ScopedExpressionId = `plugin:${string}:${string}`;

export type FacePriorityLayer = "foreground_stage" | "background_ambient";

/** lease 按层共享优先级；foreground_stage 会压过后台环境表情，但每个 lease 都必须最终 release。 */
export interface FaceLease {
  setExpression(expression: FaceExpression | ScopedExpressionId | null): void;
  setGaze(gaze: { x: number; y: number } | null): void;
  triggerBlink(): void;
  release(): void;
}

export interface PluginFaceCapability {
  registerExpression(
    localId: string,
    recipe: Record<string, unknown>,
    options?: {
      closedRest?: boolean;
      allowsBlink?: boolean;
      scope?: EffectScope;
    },
  ): ScopedExpressionId;
  // foreground_stage 额外要求 stage.ui 权限，避免后台插件抢占前台角色表情。
  acquireLease(layer: FacePriorityLayer, scope?: EffectScope): FaceLease;
}

export interface DeviceCameraFrame {
  readonly jpeg: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly facing: "front" | "back";
  readonly capturedAtMs: number;
  readonly capturedMonotonicMs?: number;
  readonly facesMonotonicMs?: number;
  readonly hfovDeg?: number;
  readonly faces: readonly DetectedCameraFace[];
}

export interface DeviceCameraFacesFrame {
  readonly width: number;
  readonly height: number;
  readonly facing: "front" | "back";
  readonly capturedAtMs: number;
  readonly capturedMonotonicMs?: number;
  readonly facesMonotonicMs?: number;
  readonly hfovDeg?: number;
  readonly faces: readonly DetectedCameraFace[];
}

export interface CroppedPortraitOptions {
  readonly facing: "front" | "back";
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly portraitId?: string;
  readonly maxDimension?: number;
  readonly jpegQuality?: number;
}

export interface CroppedPortraitResult {
  readonly uri: string;
  readonly portraitId: string;
  readonly width: number;
  readonly height: number;
  readonly byteLength: number;
  readonly capturedMonotonicMs?: number;
}

export interface PluginLanRoomCapability {
  // onRequest 在宿主 LAN 服务线程中异步执行；响应必须与收到的请求一一对应。
  openRoom(options: {
    scope?: EffectScope;
    preferredPort?: number;
    onRequest: (req: LanHttpRequest) => Promise<LanHttpResponse> | LanHttpResponse;
  }): Promise<LanRoomSession>;
}

export interface PluginVisionCapability {
  permissionStatus(): "granted" | "denied" | "undetermined" | "unavailable";
  requestPermission(): Promise<"granted" | "denied" | "unavailable">;
  captureFrame(options: { facing: "front" | "back"; maxDimension?: 320 | 640 | 1280 }): Promise<DeviceCameraFrame>;
  captureFaces?(options: { facing: "front" | "back"; maxDimension?: 320 | 640 | 1280 }): Promise<DeviceCameraFacesFrame>;
  subscribeFrames(
    options: { facing: "front" | "back"; maxDimension?: 320 | 640 | 1280; maxFps?: number; includeJpeg?: true; scope?: EffectScope },
    onFrame: (frame: DeviceCameraFrame) => Promise<void> | void,
  ): Promise<{ readonly previewSessionId: string; close(): void }>;
  // 同一朝向的相机会话由 broker 共享；close 只减少当前订阅，最后一个订阅退出才真正关流。
  subscribeFrames(
    options: { facing: "front" | "back"; maxDimension?: 320 | 640 | 1280; maxFps?: number; includeJpeg: false; scope?: EffectScope },
    onFrame: (frame: DeviceCameraFacesFrame) => Promise<void> | void,
  ): Promise<{ readonly previewSessionId: string; close(): void }>;
  captureCroppedPortrait?(options: CroppedPortraitOptions): Promise<CroppedPortraitResult>;
  deletePortrait?(portraitIdOrUri: string): boolean;
  cameraHfovDeg?(facing: "front" | "back"): number | null;
}

export type DeviceMotionSample = NativeDeviceMotionSample;

export interface PluginMotionCapability {
  availability(): "available" | "unavailable";
  latestSample(): DeviceMotionSample | null;
  resetHeading(headingDeg?: number): DeviceMotionSample | null;
  subscribeHeading(
    options: { rateHz?: number; scope?: EffectScope },
    onSample: (sample: DeviceMotionSample) => Promise<void> | void,
  ): Promise<{ readonly sessionId: string; close(): void }>;
}

export interface PluginSpeakOptions {
  readonly spokenText: string;
  readonly contextNote?: string;
  readonly delivery?: "when_idle" | "interrupt";
  // muted_broadcast 可在播放时继续收音，适合舞台播报；duplex 允许双向对话。
  readonly capturePolicy?: "duplex" | "muted_broadcast";
  readonly verbatim?: boolean;
  readonly holdAliveMs?: number;
  readonly closeToStandbyOnComplete?: boolean;
  readonly signal?: AbortSignal;
}

export type PluginContextSlice = Dispose & {
  updateSummary(summary: string): void;
};

export interface PluginAiCapability {
  // 上下文、人格和工具贡献都绑定 scope；插件停用后宿主立即停止向新回合注入这些内容。
  useContextSlice(
    slice: { readonly summary: string; readonly priority?: number },
    scope?: EffectScope,
  ): PluginContextSlice;
  usePersonaOverlay(
    overlay: { readonly mode: "append_rules" | "stage_persona"; readonly instructions: string },
    scope?: EffectScope,
  ): Dispose;
  useTurnAssembler(
    middleware: (
      draft: AiTurnDraft,
      signal: AbortSignal,
      next: (draft: AiTurnDraft) => Promise<AiTurnDraft>,
    ) => Promise<AiTurnDraft>,
    scope?: EffectScope,
  ): Dispose;
  interceptUserTurn(
    guard: (input: { channel: "voice" | "task"; text: string }) => Promise<UserTurnBailResult> | UserTurnBailResult,
    scope?: EffectScope,
  ): Dispose;
  // 多个插件 guard 按注册顺序执行，deny 优先于 ask；guard 抛错按拒绝处理。
  interceptToolCall(
    guard: (call: {
      channel: "voice" | "task";
      toolName: string;
      approvalMode: string;
      arguments: Record<string, unknown>;
      scheduleExecutionPolicy?: "check_only" | "authorized_action";
    }) => Promise<ToolCallBailResult> | ToolCallBailResult,
    scope?: EffectScope,
  ): Dispose;
  useContribution(
    contribution: {
      voiceTools?: readonly PluginVoiceTool[];
      taskTools?: (context: PluginTaskContext) => readonly AgentTool<any>[];
      skillPaths?: readonly string[];
    },
    scope?: EffectScope,
  ): Dispose;
  speak(options: PluginSpeakOptions): Promise<{ readonly completed: boolean; readonly interruptedReason?: string }>;
  listenUntil(deadlineMs: number, signal: AbortSignal): Promise<void>;
  runBackgroundTask(prompt: string): Promise<{ readonly taskId: string; readonly answer: string }>;
}

export interface PluginContext<TState = Record<string, unknown>> {
  readonly manifest: PluginManifest;
  readonly scope: EffectScope;
  forkScope(label?: string): EffectScope;
  readonly services: PluginServiceRegistry;
  readonly storage: PluginStorage;

  enabled(): boolean;
  lifecycle(): PluginLifecycleState;
  // 惰性启动会等待迁移和硬依赖；同一代并发调用复用同一次启动。
  ensureStarted(): Promise<void>;
  onAppForegroundChange(listener: (active: boolean) => void, scope?: EffectScope): Dispose;
  getState(): TState;
  setState(updater: TState | ((prev: TState) => TState)): void;

  getAuth(): PluginAuthSnapshot | undefined;
  setAuth(auth: PluginAuthSnapshot | undefined): void;
  getLastError(): PluginFailure | undefined;
  setLastExecution(receipt: CliReceipt | undefined): void;
  setLastError(failure: PluginFailure | undefined): void;
  markFailed(failure: PluginFailure): void;
  publish(event: Exclude<PluginEvent, { type: "state_changed" | "stage_changed" }>): void;

  readonly face?: PluginFaceCapability;
  readonly vision?: PluginVisionCapability;
  readonly motion?: PluginMotionCapability;
  readonly lan?: PluginLanRoomCapability;
  readonly ai?: PluginAiCapability;
  readonly stage?: PluginStageCapability;
}

export interface PluginRuntime<TCommand = unknown, TResult = unknown> {
  start(): Promise<void>;
  // reason 区分主动禁用、依赖消失和应用退出；stop 后仍会继续销毁插件 scope。
  stop?(reason: "disabled" | "dependency_lost" | "app_shutdown"): Promise<void>;
  configure?(values: Record<string, string>): Promise<void>;
  handleCommand?(command: TCommand): Promise<TResult>;
  readonly auth?: {
    begin(): Promise<{ sessionId: string }>;
    cancel(sessionId?: string): Promise<void>;
    logout(): Promise<void>;
    refresh(): Promise<void>;
  };
}

export interface PluginDefinition<TState = any, TCommand = any> {
  readonly manifest: PluginManifest;
  initialState(storage: PluginStorage): TState;
  // 迁移必须幂等到“可安全重试”的程度；成功后宿主会用新的 initialState 重新水合状态。
  migrate?(fromVersion: string, toVersion: string, storage: PluginStorage): Promise<void> | void;
  create(context: PluginContext<TState>): PluginRuntime<TCommand>;
}
