import {
  FACE_PRIORITY,
  isFaceExpression,
  type FaceExpression,
  type FaceExpressionBehavior,
  type FaceLayerLease,
  type FacePriorityLevel,
  type PluginFaceExpressionId,
  type RobotFaceController,
} from "@lulu/runtime/face";
import type { MotionBroker } from "../../capabilities/device-motion.js";
import type { VisionBroker } from "../../capabilities/device-camera.js";
import type {
  EffectScope,
  FaceLease,
  FacePriorityLayer,
  PluginFaceCapability,
  PluginManifest,
  PluginMotionCapability,
  PluginPermission,
  PluginVisionCapability,
  ScopedExpressionId,
} from "./contracts.js";
import { extractPluginFailure, PluginKernelError } from "../../../shared/plugin-failure.js";
import { validateDynamicFaceRecipeIssue } from "../../../shared/plugin-api/index.js";

function assertPluginPermission(
  manifest: PluginManifest,
  permission: PluginPermission,
  stage: string,
): void {
  if (!manifest.permissions.includes(permission)) {
    throw new PluginKernelError({
      stage,
      code: "ERR_PLUGIN_PERMISSION_DENIED",
      pluginId: manifest.id,
      reason: `Plugin "${manifest.id}" has not declared required permission "${permission}"`,
    });
  }
}

export function validatePluginFaceRecipe(
  pluginId: string,
  scopedId: ScopedExpressionId,
  recipe: Record<string, unknown>,
): void {
  const issue = validateDynamicFaceRecipeIssue(scopedId, recipe);
  if (issue) {
    throw new PluginKernelError({
      stage: "face.registerExpression",
      code: "ERR_INVALID_FACE_RECIPE",
      pluginId,
      reason: issue,
    });
  }
}

interface ManagedDynamicExpression {
  readonly id: PluginFaceExpressionId;
  readonly recipe: Record<string, unknown>;
  readonly behavior?: Partial<FaceExpressionBehavior>;
  controllerUnregister?: () => void;
}

interface ManagedPluginFaceLease {
  readonly priority: FacePriorityLevel;
  expression: FaceExpression | null;
  gaze: { x: number; y: number } | null;
  released: boolean;
  controllerLease?: FaceLayerLease;
}

/**
 * Decouples plugin face registrations & leases from UI boot timing:
 * if plugins mount and register recipes/leases during `openRuntime()` before `store.ts`
 * calls `attachFaceController(driver)`, all state is replayed atomically on attachment.
 */
export class FaceDriverHub {
  private controller?: RobotFaceController;
  private readonly expressions = new Map<PluginFaceExpressionId, ManagedDynamicExpression>();
  private readonly leases = new Set<ManagedPluginFaceLease>();

  attachController(controller: RobotFaceController | undefined): void {
    if (this.controller === controller) return;
    if (this.controller) {
      // 切换原生 controller 前先释放旧 lease/注册，避免同一表情同时挂在两套驱动上。
      for (const lease of this.leases) {
        lease.controllerLease?.release();
        lease.controllerLease = undefined;
      }
      for (const expr of this.expressions.values()) {
        expr.controllerUnregister?.();
        expr.controllerUnregister = undefined;
      }
    }
    this.controller = controller;
    if (!controller) return;

    // 重新按插件先前注册顺序回放记录，使插件挂载早于 UI 驱动时仍恢复完整表情状态。
    for (const expr of this.expressions.values()) {
      expr.controllerUnregister = controller.registerDynamicExpression(
        expr.id,
        expr.recipe,
        expr.behavior,
      );
    }
    for (const lease of this.leases) {
      if (lease.released) continue;
      lease.controllerLease = controller.acquireLayerLease(lease.priority, {
        expression: lease.expression,
        gaze: lease.gaze,
      });
    }
  }

  createCapability(manifest: PluginManifest, pluginScope: EffectScope): PluginFaceCapability | undefined {
    const canControl = manifest.permissions.includes("face.control");
    const canRegister = manifest.permissions.includes("face.register");
    if (!canControl && !canRegister) return undefined;

    return {
      registerExpression: (localId, recipe, options) => {
        assertPluginPermission(manifest, "face.register", "face.registerExpression");
        const trimmed = localId.trim();
        if (!/^[a-z0-9][a-z0-9_-]{0,47}$/.test(trimmed)) {
          throw new PluginKernelError({
            stage: "face.registerExpression",
            code: "ERR_INVALID_FACE_EXPRESSION_ID",
            pluginId: manifest.id,
            reason: `Invalid local expression id "${localId}"; expected lowercase alphanumeric/underscore/hyphen`,
          });
        }
        const scopedId: ScopedExpressionId = `plugin:${manifest.id}:${trimmed}`;
        validatePluginFaceRecipe(manifest.id, scopedId, recipe);

        // 同一插件允许覆盖同名表达式；先移除旧 controller 注册，避免新规则被旧记录遮蔽。
        const existing = this.expressions.get(scopedId);
        if (existing) {
          existing.controllerUnregister?.();
          this.expressions.delete(scopedId);
        }

        const behavior: Partial<FaceExpressionBehavior> = {
          ...(options?.closedRest !== undefined ? { closedRest: options.closedRest } : {}),
          ...(options?.allowsBlink !== undefined ? { allowsBlink: options.allowsBlink } : {}),
        };
        const record: ManagedDynamicExpression = {
          id: scopedId,
          recipe: structuredClone(recipe),
          behavior,
          controllerUnregister: this.controller?.registerDynamicExpression(scopedId, recipe, behavior),
        };
        this.expressions.set(scopedId, record);

        const targetScope = options?.scope ?? pluginScope;
        targetScope.onDispose(() => {
          const current = this.expressions.get(scopedId);
          // 同名表达式可能已被新注册替换；只有仍指向本条记录时才删除并释放 controller 注册。
          if (current !== record) return;
          this.expressions.delete(scopedId);
          for (const lease of this.leases) {
            if (lease.expression === scopedId) {
              lease.expression = null;
            }
          }
          record.controllerUnregister?.();
          record.controllerUnregister = undefined;
        });

        return scopedId;
      },

      acquireLease: (layer: FacePriorityLayer, scope?: EffectScope): FaceLease => {
        assertPluginPermission(manifest, "face.control", "face.acquireLease");
        if (layer === "foreground_stage" && !manifest.permissions.includes("stage.ui")) {
          throw new PluginKernelError({
            stage: "face.acquireLease",
            code: "ERR_PLUGIN_PERMISSION_DENIED",
            pluginId: manifest.id,
            reason: `Plugin "${manifest.id}" requires "stage.ui" permission to acquire "foreground_stage" face lease`,
          });
        }

        const priority =
          layer === "foreground_stage"
            ? FACE_PRIORITY.PLUGIN_FOREGROUND
            : FACE_PRIORITY.PLUGIN_BACKGROUND;

        // hub 先记录逻辑 lease；原生 controller 尚未挂载时也能在 attach 后按同优先级回放。
        const record: ManagedPluginFaceLease = {
          priority,
          expression: null,
          gaze: null,
          released: false,
          controllerLease: this.controller?.acquireLayerLease(priority),
        };
        this.leases.add(record);

        const release = () => {
          if (record.released) return;
          // release 幂等且同时从 hub 与原生层解绑；scope 销毁和显式调用可能同时触发。
          record.released = true;
          this.leases.delete(record);
          record.controllerLease?.release();
          record.controllerLease = undefined;
        };

        (scope ?? pluginScope).onDispose(release);

        return {
          setExpression: (expression) => {
            if (record.released) return;
            if (
              expression !== null &&
              !isFaceExpression(expression) &&
              !this.expressions.has(expression as PluginFaceExpressionId)
            ) {
              throw new PluginKernelError({
                stage: `plugin:${manifest.id}:face.setExpression`,
                code: "ERR_FACE_UNKNOWN_EXPRESSION",
                pluginId: manifest.id,
                reason: `Unknown face expression "${String(expression)}"`,
              });
            }
            record.expression = expression;
            record.controllerLease?.setExpression(expression);
          },
          setGaze: (gaze) => {
            if (record.released) return;
            record.gaze = gaze ? { x: gaze.x, y: gaze.y } : null;
            record.controllerLease?.setGaze(record.gaze);
          },
          triggerBlink: () => {
            if (record.released) return;
            record.controllerLease?.triggerBlink();
          },
          release,
        };
      },
    };
  }
}

function assertCameraFacingPermission(
  manifest: PluginManifest,
  facing: "front" | "back",
  stage: string,
): void {
  if (facing !== "front" && facing !== "back") {
    throw new PluginKernelError({
      stage,
      code: "ERR_INVALID_CAMERA_FACING",
      pluginId: manifest.id,
      reason: `Unsupported camera facing "${String(facing)}"; expected "front" or "back"`,
    });
  }
  const required: PluginPermission = facing === "front" ? "camera.front" : "camera.back";
  assertPluginPermission(manifest, required, stage);
}

function rethrowAsVisionKernelError(
  pluginId: string,
  method: string,
  error: unknown,
): never {
  if (error instanceof PluginKernelError) throw error;
  const fallbackStage = `plugin:${pluginId}:vision.${method}`;
  const failure = extractPluginFailure(error, fallbackStage, "ERR_VISION_EXECUTION_FAILED");
  throw new PluginKernelError({
    stage: failure.stage,
    code: failure.code !== undefined ? String(failure.code) : "ERR_VISION_EXECUTION_FAILED",
    pluginId,
    reason: failure.reason,
    cause: error,
  });
}

export function createVisionCapability(
  manifest: PluginManifest,
  pluginScope: EffectScope,
  vision: VisionBroker,
): PluginVisionCapability | undefined {
  const canFront = manifest.permissions.includes("camera.front");
  const canBack = manifest.permissions.includes("camera.back");
  if (!canFront && !canBack) {
    return undefined;
  }

  return {
    permissionStatus: () => vision.permissionStatus(),
    requestPermission: async () => {
      try {
        return await vision.requestPermission();
      } catch (error) {
        rethrowAsVisionKernelError(manifest.id, "requestPermission", error);
      }
    },
    captureFrame: async (options) => {
      assertCameraFacingPermission(manifest, options.facing, "vision.captureFrame");
      if (!pluginScope.active) {
        throw new PluginKernelError({
          stage: "vision.captureFrame",
          code: "ERR_PLUGIN_SCOPE_DISPOSED",
          pluginId: manifest.id,
          reason: `Plugin "${manifest.id}" scope is already disposed`,
        });
      }
      try {
        return await vision.captureFrame(options);
      } catch (error) {
        rethrowAsVisionKernelError(manifest.id, "captureFrame", error);
      }
    },
    captureFaces: async (options) => {
      assertCameraFacingPermission(manifest, options.facing, "vision.captureFaces");
      if (!pluginScope.active) {
        throw new PluginKernelError({
          stage: "vision.captureFaces",
          code: "ERR_PLUGIN_SCOPE_DISPOSED",
          pluginId: manifest.id,
          reason: `Plugin "${manifest.id}" scope is already disposed`,
        });
      }
      try {
        return await vision.captureFaces(options);
      } catch (error) {
        rethrowAsVisionKernelError(manifest.id, "captureFaces", error);
      }
    },
    captureCroppedPortrait: async (options) => {
      assertCameraFacingPermission(manifest, options.facing, "vision.captureCroppedPortrait");
      if (!pluginScope.active) {
        throw new PluginKernelError({
          stage: "vision.captureCroppedPortrait",
          code: "ERR_PLUGIN_SCOPE_DISPOSED",
          pluginId: manifest.id,
          reason: `Plugin "${manifest.id}" scope is already disposed`,
        });
      }
      try {
        return await vision.captureCroppedPortrait(options);
      } catch (error) {
        rethrowAsVisionKernelError(manifest.id, "captureCroppedPortrait", error);
      }
    },
    deletePortrait: (portraitIdOrUri) => {
      if (!pluginScope.active) {
        throw new PluginKernelError({
          stage: "vision.deletePortrait",
          code: "ERR_PLUGIN_SCOPE_DISPOSED",
          pluginId: manifest.id,
          reason: `Plugin "${manifest.id}" scope is already disposed`,
        });
      }
      try {
        return vision.deletePortrait(portraitIdOrUri);
      } catch (error) {
        rethrowAsVisionKernelError(manifest.id, "deletePortrait", error);
      }
    },
    cameraHfovDeg: (facing) => {
      assertCameraFacingPermission(manifest, facing, "vision.cameraHfovDeg");
      if (!pluginScope.active) {
        throw new PluginKernelError({
          stage: "vision.cameraHfovDeg",
          code: "ERR_PLUGIN_SCOPE_DISPOSED",
          pluginId: manifest.id,
          reason: `Plugin "${manifest.id}" scope is already disposed`,
        });
      }
      return vision.cameraHfovDeg(facing);
    },
    subscribeFrames: (async (options: any, onFrame: any) => {
      assertCameraFacingPermission(manifest, options.facing, "vision.subscribeFrames");
      const targetScope = options.scope ?? pluginScope;
      if (!targetScope.active) {
        throw new PluginKernelError({
          stage: "vision.subscribeFrames",
          code: "ERR_PLUGIN_SCOPE_DISPOSED",
          pluginId: manifest.id,
          reason: `Target EffectScope "${targetScope.id}" is already disposed`,
        });
      }
      let handle: { readonly previewSessionId: string; close(): void };
      try {
        handle = await vision.subscribeFrames(
          {
            facing: options.facing,
            maxDimension: options.maxDimension,
            maxFps: options.maxFps,
            includeJpeg: options.includeJpeg,
          },
          onFrame,
        );
      } catch (error) {
        rethrowAsVisionKernelError(manifest.id, "subscribeFrames", error);
      }
      if (!targetScope.active) {
        // 订阅建立期间 scope 可能已销毁；迟到返回的原生句柄必须立刻关闭，不能泄漏硬件会话。
        handle.close();
        throw new PluginKernelError({
          stage: "vision.subscribeFrames",
          code: "ERR_PLUGIN_SCOPE_DISPOSED",
          pluginId: manifest.id,
          reason: `Target EffectScope "${targetScope.id}" disposed while camera session was opening`,
        });
      }
      const unregisterDispose = targetScope.onDispose(() => {
        handle.close();
      });
      return {
        previewSessionId: handle.previewSessionId,
        close: () => {
          handle.close();
          unregisterDispose();
        },
      };
    }) as PluginVisionCapability["subscribeFrames"],
  };
}

function rethrowAsMotionKernelError(
  pluginId: string,
  method: string,
  error: unknown,
): never {
  if (error instanceof PluginKernelError) throw error;
  const fallbackStage = `plugin:${pluginId}:motion.${method}`;
  const failure = extractPluginFailure(error, fallbackStage, "ERR_MOTION_EXECUTION_FAILED");
  throw new PluginKernelError({
    stage: failure.stage,
    code: failure.code !== undefined ? String(failure.code) : "ERR_MOTION_EXECUTION_FAILED",
    pluginId,
    reason: failure.reason,
    cause: error,
  });
}

export function createMotionCapability(
  manifest: PluginManifest,
  pluginScope: EffectScope,
  motion: MotionBroker,
): PluginMotionCapability | undefined {
  if (!manifest.permissions.includes("sensor.motion")) {
    return undefined;
  }

  return {
    availability: () => motion.availability(),
    latestSample: () => motion.latestSample(),
    resetHeading: (headingDeg) => {
      try {
        return motion.resetHeading(headingDeg);
      } catch (error) {
        rethrowAsMotionKernelError(manifest.id, "resetHeading", error);
      }
    },
    subscribeHeading: async (options, onSample) => {
      const targetScope = options.scope ?? pluginScope;
      if (!targetScope.active) {
        throw new PluginKernelError({
          stage: "motion.subscribeHeading",
          code: "ERR_PLUGIN_SCOPE_DISPOSED",
          pluginId: manifest.id,
          reason: `Target EffectScope "${targetScope.id}" is already disposed`,
        });
      }
      let handle: { readonly sessionId: string; close(): void };
      try {
        handle = await motion.subscribeHeading({ rateHz: options.rateHz }, onSample);
      } catch (error) {
        rethrowAsMotionKernelError(manifest.id, "subscribeHeading", error);
      }
      if (!targetScope.active) {
        // IMU 会话同样在异步建立后重查 scope，防止已停用插件留下传感器订阅。
        handle.close();
        throw new PluginKernelError({
          stage: "motion.subscribeHeading",
          code: "ERR_PLUGIN_SCOPE_DISPOSED",
          pluginId: manifest.id,
          reason: `Target EffectScope "${targetScope.id}" disposed while IMU session was starting`,
        });
      }
      const unregisterDispose = targetScope.onDispose(() => {
        handle.close();
      });
      return {
        sessionId: handle.sessionId,
        close: () => {
          handle.close();
          unregisterDispose();
        },
      };
    },
  };
}

// 分块长度取 8192：QuickJS 的 `String.fromCharCode.apply` 参数上限远高于这个值，
// 8 KB 既能摊薄函数调用开销，又留足余量给不同宿主实现。
const BASE64_CHUNK = 8192;

/** 编码走宿主 `btoa`。实测 2 MB 数据：逐位拼接 1056 ms，宿主 349 ms，
 *  两者输出逐字节相同（覆盖 1/2/3/7/255/256/1024/8193 字节尾部补齐）。 */
export function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += BASE64_CHUNK) {
    binary += String.fromCharCode.apply(
      null,
      Array.from(bytes.subarray(i, i + BASE64_CHUNK)),
    );
  }
  return btoa(binary);
}
