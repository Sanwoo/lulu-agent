import type {
  EffectScope,
  FaceLease,
  PluginFaceCapability,
  PluginStagePresentation,
  ScopedExpressionId,
} from "../../core/contracts.js";
import type {
  UndercoverPhase,
  UndercoverSurfaceMode,
} from "../../../../shared/plugin-public/undercover.js";

export type UndercoverFaceSlot =
  | "host_lobby"
  | "host_dealing"
  | "host_round"
  | "host_speaking"
  | "host_voting"
  | "host_reveal"
  | "host_victory";

export const UNDERCOVER_DYNAMIC_FACE_RECIPES: Readonly<
  Record<
    UndercoverFaceSlot,
    {
      readonly recipe: Record<string, unknown>;
      readonly closedRest?: boolean;
      readonly allowsBlink?: boolean;
    }
  >
> = {
  host_lobby: {
    recipe: {
      tint: "ivory",
      ambient: 0.92,
      breath: true,
      eyes: [{ shape: "pill" }, { shape: "pill" }],
    },
  },
  host_dealing: {
    recipe: {
      tint: "ivory",
      ambient: 0.92,
      breath: true,
      eyes: [
        { shape: "pill", lid: { top: 0.14 } },
        { shape: "pill", lid: { top: 0.14 } },
      ],
    },
  },
  host_round: {
    recipe: {
      tint: "sage",
      ambient: 0.86,
      breath: true,
      eyes: [{ shape: "pill" }, { shape: "pill" }],
      glyphs: [{ k: "question", slot: "ur" }],
    },
  },
  host_speaking: {
    recipe: {
      tint: "warm",
      ambient: 0.9,
      breath: true,
      eyes: [{ shape: "pill" }, { shape: "pill" }],
      glyphs: [{ k: "spark_exclaim", slot: "r" }],
    },
  },
  host_voting: {
    recipe: {
      tint: "amber",
      ambient: 0.84,
      breath: true,
      eyes: [
        { shape: "pill", lid: { top: 0.24 } },
        { shape: "pill", lid: { top: 0.24 } },
      ],
    },
  },
  host_reveal: {
    recipe: {
      tint: "mist",
      ambient: 0.8,
      breath: true,
      eyes: [
        { shape: "pill", lid: { top: 0.34 } },
        { shape: "pill", lid: { top: 0.34 } },
      ],
    },
  },
  host_victory: {
    recipe: {
      tint: "warm",
      ambient: 0.95,
      breath: true,
      eyes: [
        { shape: "chevron", dy: -3 },
        { shape: "chevron", dy: -3 },
      ],
      glyphs: [{ k: "confetti", slot: "ur" }, { k: "spark_exclaim", slot: "r" }],
    },
  },
};

/**
 * 谁是卧底的舞台只声明 capsule 与 canvas 两个槽位；手机/抽屉由 LAN 副屏承载，因此恒为 null。
 */
export function resolveStagePresentation(input: {
  readonly phase: UndercoverPhase;
  readonly surfaceMode: UndercoverSurfaceMode;
}): PluginStagePresentation | null {
  const { phase, surfaceMode } = input;
  if (phase === "idle") return null;

  const narrow = surfaceMode === "lan_companion";
  const surfaces = {
    canvas: true,
    capsule: { placement: "top_bar" as const },
    drawer: null,
    companion: false,
  };
  const hostChrome = {
    hideDefaultDock: true,
    confirmSystemBackExit: phase !== "lobby" && phase !== "game_over",
  };

  switch (phase) {
    case "lobby":
      return { active: true, facePosture: { kind: "floating_top", scale: 0.18, chrome: "frameless" }, surfaces, hostChrome };
    case "dealing":
      return { active: true, facePosture: { kind: "split_left", widthRatio: narrow ? 0.26 : 0.34 }, surfaces, hostChrome };
    case "round_intro":
    case "speaking":
      return { active: true, facePosture: { kind: "split_left", widthRatio: narrow ? 0.28 : 0.32 }, surfaces, hostChrome };
    case "voting":
    case "vote_reveal":
      return { active: true, facePosture: { kind: "floating_top", scale: 0.18, chrome: "frameless" }, surfaces, hostChrome };
    case "game_over":
      return { active: true, facePosture: { kind: "split_left", widthRatio: 0.3 }, surfaces, hostChrome };
  }
}

export function defaultAbortableSleep(
  ms: number,
  signal?: AbortSignal,
): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export interface UndercoverChoreographyOptions {
  readonly face?: PluginFaceCapability;
  readonly pluginScope: EffectScope;
}

export class UndercoverChoreographer {
  private readonly expressionIds = new Map<UndercoverFaceSlot, ScopedExpressionId>();
  private activeFaceLease: FaceLease | null = null;

  constructor(private readonly options: UndercoverChoreographyOptions) {
    this.registerExpressions();
  }

  private registerExpressions(): void {
    const face = this.options.face;
    if (!face) return;
    const slots = Object.keys(UNDERCOVER_DYNAMIC_FACE_RECIPES) as UndercoverFaceSlot[];
    for (const slot of slots) {
      const spec = UNDERCOVER_DYNAMIC_FACE_RECIPES[slot];
      const scopedId = face.registerExpression(slot, spec.recipe, {
        closedRest: spec.closedRest,
        allowsBlink: spec.allowsBlink,
        scope: this.options.pluginScope,
      });
      this.expressionIds.set(slot, scopedId);
    }
  }

  async ensureMatchLeases(matchScope: EffectScope): Promise<void> {
    if (this.options.face && !this.activeFaceLease) {
      const lease = this.options.face.acquireLease("foreground_stage", matchScope);
      this.activeFaceLease = lease;
      // 对局 scope 销毁时自动解绑；身份检查防止旧 scope 清理掉新对局刚建立的 lease。
      matchScope.onDispose(() => {
        if (this.activeFaceLease === lease) this.activeFaceLease = null;
      });
    }
  }

  async releaseMatchLeases(): Promise<void> {
    const faceLease = this.activeFaceLease;
    this.activeFaceLease = null;
    if (faceLease) faceLease.release();
  }

  setFaceSlot(slot: UndercoverFaceSlot, gaze?: { x: number; y: number } | null): void {
    if (!this.activeFaceLease) return;
    const id = this.expressionIds.get(slot);
    if (id) this.activeFaceLease.setExpression(id);
    if (gaze !== undefined) this.activeFaceLease.setGaze(gaze);
  }

  applyPhaseAtmosphere(phase: UndercoverPhase): void {
    switch (phase) {
      case "lobby":
        this.setFaceSlot("host_lobby", { x: 0, y: 0 });
        break;
      case "dealing":
        this.setFaceSlot("host_dealing", { x: 0, y: 0 });
        break;
      case "round_intro":
        this.setFaceSlot("host_round", { x: 0, y: 0 });
        break;
      case "speaking":
        this.setFaceSlot("host_speaking", { x: 0, y: 0 });
        break;
      case "voting":
      case "vote_reveal":
        this.setFaceSlot(phase === "voting" ? "host_voting" : "host_reveal", { x: 0, y: 0 });
        break;
      case "game_over":
        this.setFaceSlot("host_victory", { x: 0, y: 0 });
        break;
      case "idle":
        break;
    }
  }
}
