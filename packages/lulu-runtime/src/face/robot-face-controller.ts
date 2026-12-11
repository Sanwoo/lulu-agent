import {
  FACE_EXPRESSION_IDS,
  getFaceExpressionBehavior,
  isFaceExpression,
  registerDynamicFaceBehavior,
  type CanonicalFaceExpression,
  type FaceExpression,
  type FaceExpressionBehavior,
  type PluginFaceExpressionId,
} from "./face-expressions.js";

export {
  FACE_EXPRESSION_IDS,
  getFaceExpressionBehavior,
  isFaceExpression,
  registerDynamicFaceBehavior,
  type CanonicalFaceExpression,
  type FaceExpression,
  type FaceExpressionBehavior,
  type PluginFaceExpressionId,
};

export type BlinkState = "open" | "closing" | "closed" | "opening";

export interface EyeGaze {
  x: number; // -1 (left) to 1 (right)
  y: number; // -1 (down) to 1 (up)
}

export interface RobotFaceState {
  expression: FaceExpression;
  gaze: EyeGaze;
  blinkState: BlinkState;
  blinkProgress: number; // 0.0 (fully open) to 1.0 (fully closed)
}

/**
 * Six-tier face priority stack (P0 highest -> P5 default idle):
 * P0 SYSTEM_CRITICAL   > P1 TRANSIENT > P2 PLUGIN_FOREGROUND
 * > P3 CONVERSATIONAL  > P4 PLUGIN_BACKGROUND > P5 DEFAULT_IDLE
 */
export const FACE_PRIORITY = {
  SYSTEM_CRITICAL: 0,
  TRANSIENT: 1,
  PLUGIN_FOREGROUND: 2,
  CONVERSATIONAL: 3,
  PLUGIN_BACKGROUND: 4,
  DEFAULT_IDLE: 5,
} as const;

export type FacePriorityLevel = (typeof FACE_PRIORITY)[keyof typeof FACE_PRIORITY];

export interface FaceLayerLease {
  setExpression(expression: FaceExpression | null): void;
  setGaze(gaze: EyeGaze | null): void;
  triggerBlink(): void;
  release(): void;
}

interface InternalFaceLease {
  readonly id: number;
  readonly priority: FacePriorityLevel;
  seq: number;
  expression: FaceExpression | null;
  gaze: EyeGaze | null;
  released: boolean;
}

function clampGaze(gaze: EyeGaze): EyeGaze {
  return {
    x: Math.max(-1.0, Math.min(1.0, gaze.x)),
    y: Math.max(-1.0, Math.min(1.0, gaze.y)),
  };
}

export class RobotFaceController {
  private baseExpression: FaceExpression = "neutral";
  private baseGaze: EyeGaze = { x: 0, y: 0 };
  private expression: FaceExpression = "neutral";
  private gaze: EyeGaze = { x: 0, y: 0 };
  private blinkState: BlinkState = "open";
  private blinkProgress = 0.0;
  private onStateChange?: () => void;
  private blinkTimers: Array<ReturnType<typeof setTimeout>> = [];
  private nextLeaseId = 1;
  // 新增或更新租约都会刷新 seq；同优先级下最近一次操作优先。
  private nextLeaseSeq = 1;
  private readonly leases = new Map<number, InternalFaceLease>();
  private readonly dynamicRecipes = new Map<PluginFaceExpressionId, Record<string, unknown>>();
  private readonly dynamicDisposers = new Map<PluginFaceExpressionId, () => void>();
  private recipeSyncBridge?: (id: PluginFaceExpressionId, recipe: Record<string, unknown> | null) => void;

  // Built-in host leases for P0, P1, and P3 so `setHostPresence` composes seamlessly with P2 & P4 plugins
  private hostSystemLease?: InternalFaceLease;
  private hostTransientLease?: InternalFaceLease;
  private hostConversationalLease?: InternalFaceLease;

  constructor(
    options: {
      onStateChange?: () => void;
    } = {},
  ) {
    this.onStateChange = options.onStateChange;
  }

  public getState(): RobotFaceState {
    return {
      expression: this.expression,
      gaze: { ...this.gaze },
      blinkState: this.blinkState,
      blinkProgress: this.blinkProgress,
    };
  }

  /**
   * Connects UI renderer recipe registry (`face-recipes.ts`) and replays any dynamic plugin recipes.
   */
  public attachRecipeSyncBridge(
    bridge: ((id: PluginFaceExpressionId, recipe: Record<string, unknown> | null) => void) | undefined,
  ): void {
    this.recipeSyncBridge = bridge;
    if (bridge) {
      for (const [id, recipe] of this.dynamicRecipes) {
        bridge(id, recipe);
      }
    }
  }

  public getDynamicRecipe(id: PluginFaceExpressionId): Record<string, unknown> | undefined {
    return this.dynamicRecipes.get(id);
  }

  private assertKnownExpression(expr: FaceExpression | null | undefined, stage: string): FaceExpression | null {
    if (expr === null || expr === undefined) return null;
    if (isFaceExpression(expr) || this.dynamicRecipes.has(expr as PluginFaceExpressionId)) {
      return expr;
    }
    throw Object.assign(new Error(`Unknown face expression "${String(expr)}"`), {
      stage,
      code: "ERR_FACE_UNKNOWN_EXPRESSION",
    });
  }

  /**
   * Registers a plugin-scoped expression recipe and behavior flags; returns an idempotent unregister function.
   */
  public registerDynamicExpression(
    id: PluginFaceExpressionId,
    recipe: Record<string, unknown>,
    behavior?: Partial<FaceExpressionBehavior>,
  ): () => void {
    // 同 ID 重新注册先释放旧行为，避免旧 disposer 之后误删新配方。
    this.dynamicDisposers.get(id)?.();
    const unregisterBehavior = registerDynamicFaceBehavior(id, behavior);
    this.dynamicRecipes.set(id, recipe);
    this.recipeSyncBridge?.(id, recipe);

    let disposed = false;
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      if (this.dynamicDisposers.get(id) === dispose) {
        this.dynamicDisposers.delete(id);
      }
      unregisterBehavior();
      this.dynamicRecipes.delete(id);
      this.recipeSyncBridge?.(id, null);
      // 清除仍指向已删除配方的租约和基础表情，否则下一次重算会保留悬空 ID。
      for (const lease of this.leases.values()) {
        if (lease.expression === id) {
          lease.expression = null;
        }
      }
      if (this.baseExpression === id) {
        this.baseExpression = "neutral";
      }
      this.recomputeEffectiveState();
    };
    this.dynamicDisposers.set(id, dispose);
    return dispose;
  }

  /**
   * Acquires a priority-layered lease on the P0–P5 stack.
   * `expression` and `gaze` compose orthogonally: e.g., P3 `speaking` + P4 plugin `gaze` tracking.
   */
  public acquireLayerLease(
    priority: FacePriorityLevel,
    initial: { expression?: FaceExpression | null; gaze?: EyeGaze | null } = {},
  ): FaceLayerLease {
    const initialExpression = this.assertKnownExpression(initial.expression, "face.acquireLayerLease");
    // 表达式与视线各自按优先级取值，允许上层说话表情叠加下层目光追踪。
    const record: InternalFaceLease = {
      id: this.nextLeaseId++,
      priority,
      seq: this.nextLeaseSeq++,
      expression: initialExpression,
      gaze: initial.gaze ? clampGaze(initial.gaze) : null,
      released: false,
    };
    this.leases.set(record.id, record);
    this.recomputeEffectiveState();

    return {
      setExpression: (expr) => {
        if (record.released) return;
        const resolved = this.assertKnownExpression(expr, "face.lease.setExpression");
        if (record.expression === resolved) {
          this.recomputeEffectiveState({ resetInterruptedBlink: true });
          return;
        }
        record.expression = resolved;
        record.seq = this.nextLeaseSeq++;
        this.recomputeEffectiveState({ resetInterruptedBlink: true });
      },
      setGaze: (nextGaze) => {
        if (record.released) return;
        const clamped = nextGaze ? clampGaze(nextGaze) : null;
        const unchanged =
          (record.gaze === null && clamped === null) ||
          (record.gaze !== null &&
            clamped !== null &&
            record.gaze.x === clamped.x &&
            record.gaze.y === clamped.y);
        if (unchanged) return;
        record.gaze = clamped;
        record.seq = this.nextLeaseSeq++;
        this.recomputeEffectiveState();
      },
      triggerBlink: () => {
        if (record.released) return;
        this.triggerBlink();
      },
      release: () => {
        // release 幂等；已释放租约不能继续响应 setExpression 或 setGaze。
        if (record.released) return;
        record.released = true;
        this.leases.delete(record.id);
        this.recomputeEffectiveState();
      },
    };
  }

  /**
   * Updates host-owned P0 (system critical), P1 (transient), P3 (conversational), and P5 (idle)
   * slots atomically while preserving P2 (foreground stage plugin) and P4 (background companion plugin).
   */
  public setHostPresence(presence: {
    systemCritical?: FaceExpression | null;
    transient?: FaceExpression | null;
    conversational?: FaceExpression | null;
    idle?: FaceExpression;
  }): void {
    let changed = false;
    // 只更新显式传入的槽位；未传字段保持原租约，前台和后台插件租约完全不动。
    const updateSlot = (
      current: InternalFaceLease | undefined,
      priority: FacePriorityLevel,
      expr: FaceExpression | null | undefined,
    ): InternalFaceLease | undefined => {
      if (expr === undefined) return current;
      if (!expr) {
        if (current) {
          current.released = true;
          this.leases.delete(current.id);
          changed = true;
        }
        return undefined;
      }
      if (current) {
        if (current.expression !== expr) {
          current.expression = expr;
          current.seq = this.nextLeaseSeq++;
          changed = true;
        }
        return current;
      }
      changed = true;
      const created: InternalFaceLease = {
        id: this.nextLeaseId++,
        priority,
        seq: this.nextLeaseSeq++,
        expression: expr,
        gaze: null,
        released: false,
      };
      this.leases.set(created.id, created);
      return created;
    };

    this.hostSystemLease = updateSlot(
      this.hostSystemLease,
      FACE_PRIORITY.SYSTEM_CRITICAL,
      presence.systemCritical,
    );
    this.hostTransientLease = updateSlot(
      this.hostTransientLease,
      FACE_PRIORITY.TRANSIENT,
      presence.transient,
    );
    this.hostConversationalLease = updateSlot(
      this.hostConversationalLease,
      FACE_PRIORITY.CONVERSATIONAL,
      presence.conversational,
    );
    if (presence.idle && this.baseExpression !== presence.idle) {
      this.baseExpression = presence.idle;
      changed = true;
    }
    if (changed) {
      this.recomputeEffectiveState({ resetInterruptedBlink: true });
    }
  }

  public setExpression(expression: FaceExpression): void {
    const resolved = this.assertKnownExpression(expression, "face.setExpression");
    this.baseExpression = resolved ?? "neutral";
    this.recomputeEffectiveState({ resetInterruptedBlink: true });
  }

  public setGaze(x: number, y: number): void {
    this.baseGaze = clampGaze({ x, y });
    this.recomputeEffectiveState({ emitOnGazeChange: false });
  }

  private recomputeEffectiveState(
    options: { emitOnGazeChange?: boolean; resetInterruptedBlink?: boolean } = {},
  ): void {
    const emitOnGazeChange = options.emitOnGazeChange ?? true;
    const resetInterruptedBlink = options.resetInterruptedBlink ?? false;
    // 数字越小优先级越高；同优先级用更大的 seq 表示更新的操作。
    const ordered = [...this.leases.values()].sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      return b.seq - a.seq;
    });

    let targetExpression: FaceExpression = this.baseExpression;
    for (const lease of ordered) {
      if (lease.expression && isFaceExpression(lease.expression)) {
        targetExpression = lease.expression;
        break;
      }
    }
    if (!isFaceExpression(targetExpression)) {
      targetExpression = "neutral";
    }

    const prevBehavior = getFaceExpressionBehavior(this.expression);
    const behavior = getFaceExpressionBehavior(targetExpression);

    let targetGaze: EyeGaze = this.baseGaze;
    if (behavior.closedRest) {
      // 闭眼休息时强制归零视线，覆盖下层租约提供的目光。
      targetGaze = { x: 0, y: 0 };
    } else {
      for (const lease of ordered) {
        if (lease.gaze !== null) {
          targetGaze = lease.gaze;
          break;
        }
      }
    }

    const exprChanged = this.expression !== targetExpression;
    const gazeChanged =
      this.gaze.x !== targetGaze.x || this.gaze.y !== targetGaze.y;
    const blinkReset =
      !behavior.closedRest &&
      (exprChanged || resetInterruptedBlink) &&
      (this.blinkState !== "open" || this.blinkProgress !== 0);

    this.expression = targetExpression;
    this.gaze = { ...targetGaze };

    if (behavior.closedRest) {
      // 闭眼状态直接锁死眨眼进度，不再等待动画计时器。
      this.clearBlinkTimers();
      this.blinkState = "closed";
      this.blinkProgress = 1.0;
    } else if (exprChanged || blinkReset) {
      if (!behavior.allowsBlink || blinkReset) {
        this.clearBlinkTimers();
      }
      if (blinkReset) {
        // 表情切换打断半闭眨眼时立即恢复睁眼，避免闭眼状态卡在中间帧。
        this.blinkState = "open";
        this.blinkProgress = 0.0;
      }
    }

    if (exprChanged || blinkReset || (emitOnGazeChange && gazeChanged)) {
      this.onStateChange?.();
    }
  }

  public triggerBlink(): void {
    if (!getFaceExpressionBehavior(this.expression).allowsBlink) return;
    this.clearBlinkTimers();
    this.blinkState = "closing";
    this.blinkProgress = 0.5;
    this.onStateChange?.();

    // 每段延时到来时都会重新检查当前表情是否允许眨眼，中途切换表情可自然中止。
    // 节奏按规范 §6：闭合 110ms、睁开 170ms。
    this.scheduleBlink(() => {
      this.blinkState = "closed";
      this.blinkProgress = 1.0;
      this.onStateChange?.();
      this.scheduleBlink(() => {
        this.blinkState = "opening";
        this.blinkProgress = 0.5;
        this.onStateChange?.();
        this.scheduleBlink(() => {
          this.blinkState = "open";
          this.blinkProgress = 0.0;
          this.onStateChange?.();
        }, 170);
      }, 55);
    }, 55);
  }

  /** Release pending animation work and dynamic expression registrations when unmounting. */
  public dispose(): void {
    this.clearBlinkTimers();
    // 注销动态配方会恢复基础表情并触发重算，不能只清理计时器。
    for (const unregister of [...this.dynamicDisposers.values()]) {
      unregister();
    }
    this.dynamicDisposers.clear();
  }

  private scheduleBlink(callback: () => void, delayMs: number): void {
    const timer = setTimeout(() => {
      this.blinkTimers = this.blinkTimers.filter((entry) => entry !== timer);
      if (getFaceExpressionBehavior(this.expression).allowsBlink) callback();
    }, delayMs);
    this.blinkTimers.push(timer);
  }

  private clearBlinkTimers(): void {
    this.blinkTimers.forEach(clearTimeout);
    this.blinkTimers = [];
  }

}


