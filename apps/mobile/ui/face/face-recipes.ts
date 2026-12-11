import type {
  CanonicalFaceExpression,
  FaceExpression,
  PluginFaceExpressionId,
} from "@lulu/runtime/face";
import { validateDynamicFaceRecipeIssue } from "../../shared/plugin-api";
import { createBareStageError } from "../../shared/stage-error";

export type { CanonicalFaceExpression, FaceExpression, PluginFaceExpressionId };

export type FaceTint =
  | "warm"
  | "ivory"
  | "coral"
  | "amber"
  | "sage"
  | "rose"
  | "mist";

export type EyeShapeKind =
  | "pill"
  | "arc_up"
  | "arc_down"
  | "line"
  | "chevron"
  | "heart"
  | "star"
  | "spiral"
  | "dot";

export interface EyelidSpec {
  /** Fraction of eye height masked from the top edge (0..0.85). */
  top?: number;
  /** Fraction of eye height masked from the bottom edge (0..0.85). */
  bottom?: number;
  /** Rotation of the eyelid edge in degrees (clockwise in screen space). */
  angle?: number;
}

export interface EyeSpec {
  shape?: EyeShapeKind;
  /** Multiplier on the half-width of the eye. */
  w?: number;
  /** Multiplier on the half-height of the eye. */
  h?: number;
  dx?: number;
  dy?: number;
  lid?: EyelidSpec;
  opacity?: number;
}

export type FaceGlyphKind =
  | "spark_exclaim"
  | "star_sparkle"
  | "forehead_star"
  | "question"
  | "blush"
  | "heart_float"
  | "teardrop"
  | "corner_tear"
  | "gloom_lines"
  | "sweat_drop"
  | "sigh_puff"
  | "zzz"
  | "coffee_cup"
  | "chew_cheeks"
  | "straw_cup"
  | "music_notes"
  | "glasses"
  | "scan_trails"
  | "under_arc"
  | "timer_clock"
  | "confetti"
  | "terminal_prompt"
  | "magnifier"
  | "checkmark"
  | "warning_bang"
  | "memory_dots"
  | "hourglass"
  | "offline_wave"
  | "wifi_arcs"
  | "sun_rays"
  | "raindrops";

export type GlyphSlot = "ur" | "r";

export interface GlyphSpec {
  k: FaceGlyphKind;
  slot?: GlyphSlot;
}

export type RingMode = "steady" | "pulse" | "sweep" | "flash" | "voice";

export interface RingSpec {
  glow: number;
  mode: RingMode;
}

export interface FaceExpressionRecipe {
  tint?: FaceTint;
  /** 歪头角（度，正值顺时针）。 */
  tilt?: number;
  /** 点头位移（逻辑像素）。 */
  nod?: number;
  /** 转头 -1..1（负值向左）。 */
  turn?: number;
  ring?: RingSpec;
  eyes: readonly [EyeSpec, EyeSpec];
  glyphs?: readonly GlyphSpec[];
  /** 整脸亮度系数 0..1，默认 1。 */
  ambient?: number;
  /** 是否允许呼吸缩放，默认 true。 */
  breath?: boolean;
}

const pill = (spec: EyeSpec = {}): EyeSpec => ({ shape: "pill", ...spec });
const both = (spec: EyeSpec = {}): readonly [EyeSpec, EyeSpec] => [pill(spec), pill(spec)];
/** 镜像眼睑角度：左眼取给定值，右眼取反。 */
const slanted = (
  base: EyeSpec,
  lid: { top?: number; bottom?: number; angle: number },
): readonly [EyeSpec, EyeSpec] => [
  pill({ ...base, lid: { ...lid } }),
  pill({ ...base, lid: { ...lid, angle: -lid.angle } }),
];
const SAD = -14; // 外眼角更低
const ANGRY = 16; // 内眼角更低

/**
 * Declarative 63-expression catalog (#01-#63) on the 620 x 340 OLED stage.
 * v2 grammar: no mouth, no brows, no glow; every emotion is carried by eye shape,
 * eyelid, gaze, head pose and ring light.
 */
export const FACE_EXPRESSION_RECIPES: Record<
  CanonicalFaceExpression,
  FaceExpressionRecipe
> = {
  // ---------------- Group 1: Core Presence & Voice (#01-#12) ----------------
  neutral: { eyes: both() },
  listening: {
    eyes: both({ h: 1.06, dy: -3 }),
    tilt: -2,
    ring: { glow: 0.75, mode: "pulse" },
  },
  thinking: {
    eyes: [pill({ w: 0.94, h: 0.94, dx: -8, dy: -8 }), pill({ w: 1, h: 1, dx: -8, dy: -11 })],
    tilt: 4,
    ring: { glow: 0.8, mode: "sweep" },
  },
  speaking: {
    eyes: both({ h: 1.03, dy: -2 }),
    ring: { glow: 1, mode: "voice" },
  },
  curious: {
    eyes: [pill({ w: 0.9, h: 0.9, dx: 4, dy: 4 }), pill({ w: 1.1, h: 1.12, dx: -2, dy: -6 })],
    tilt: 9,
  },
  sleeping: {
    eyes: [{ shape: "line", opacity: 0.35 }, { shape: "line", opacity: 0.35 }],
    nod: 6,
    tilt: -5,
    breath: false,
    ambient: 0.9,
  },
  alarmed: {
    tint: "coral",
    eyes: both({ w: 1.08, h: 1.14, dy: -3 }),
    ring: { glow: 1, mode: "flash" },
  },
  wake_spark: {
    tint: "ivory",
    eyes: both({ w: 1.05, h: 1.2, dy: -2 }),
    ring: { glow: 0.8, mode: "flash" },
    glyphs: [{ k: "spark_exclaim", slot: "ur" }],
  },
  aha_eureka: {
    tint: "ivory",
    eyes: both({ h: 1.1, dy: 2 }),
    tilt: -3,
    glyphs: [{ k: "star_sparkle", slot: "ur" }],
  },
  confused: {
    eyes: [pill(), pill({ w: 0.9, h: 0.86, lid: { top: 0.24 } })],
    tilt: 7,
    glyphs: [{ k: "question", slot: "ur" }],
  },
  interrupted: {
    eyes: both({ w: 1.02, h: 0.86, dy: 2, lid: { top: 0.08 } }),
    nod: -3,
  },
  wave_bye: {
    eyes: both({ lid: { bottom: 0.22 } }),
    tilt: -8,
    turn: -0.3,
  },

  // ---------------- Group 2: Joy, Affection & Charm (#13-#24) ----------------
  happy_squint: {
    eyes: [{ shape: "arc_up" }, { shape: "arc_up" }],
    tilt: -4,
  },
  laughing: {
    eyes: [{ shape: "chevron" }, { shape: "chevron" }],
    tilt: 3,
  },
  wink: {
    eyes: [pill(), { shape: "arc_up", dy: 4 }],
    tilt: 5,
  },
  love_eyes: {
    tint: "rose",
    eyes: [{ shape: "heart" }, { shape: "heart" }],
    ring: { glow: 0.55, mode: "pulse" },
  },
  shy_blush: {
    eyes: both({ w: 0.92, h: 0.92, dx: 8, dy: 5, lid: { top: 0.2 } }),
    tilt: 6,
    glyphs: [{ k: "blush" }],
  },
  starry_eyed: {
    tint: "ivory",
    eyes: [{ shape: "star" }, { shape: "star" }],
    glyphs: [{ k: "star_sparkle", slot: "ur" }],
  },
  smug_proud: {
    eyes: [pill({ dy: -2, lid: { top: 0.45 } }), pill({ dy: -2, lid: { top: 0.3, angle: -10 } })],
    turn: 0.35,
    tilt: -7,
  },
  kitty_playful: {
    eyes: [
      pill({ w: 1.1, h: 1.08, dx: -6, lid: { top: 0.06, bottom: 0.1 } }),
      pill({ w: 1.1, h: 1.08, dx: 6, lid: { top: 0.06, bottom: 0.1 } }),
    ],
    tilt: 8,
  },
  touched_warm: {
    eyes: both({ h: 1.05, lid: { bottom: 0.12 } }),
    tilt: -3,
    glyphs: [{ k: "under_arc" }],
  },
  kissy: {
    tint: "rose",
    eyes: [{ shape: "arc_up" }, { shape: "arc_up" }],
    tilt: 6,
    glyphs: [{ k: "heart_float", slot: "r" }],
  },
  excited_bounce: {
    tint: "ivory",
    eyes: both({ w: 1.08, h: 1.14, dy: -4 }),
    glyphs: [{ k: "star_sparkle", slot: "ur" }],
  },
  zen_content: {
    eyes: [{ shape: "arc_down" }, { shape: "arc_down" }],
    tilt: -3,
  },

  // ---------------- Group 3: Moods, Sassy & Quirky (#25-#36) ----------------
  pouty: {
    eyes: both({ h: 0.92, dx: 12, lid: { top: 0.2, angle: SAD } }),
    turn: -0.6,
    tilt: -8,
  },
  sad_droop: {
    eyes: slanted({ h: 0.94, dy: 6 }, { top: 0.38, angle: SAD }),
    tilt: 5,
    ambient: 0.92,
  },
  teary_cry: {
    eyes: slanted({ dy: 4 }, { top: 0.3, angle: SAD }),
    tilt: 4,
    glyphs: [{ k: "teardrop" }],
  },
  grumpy_puff: {
    eyes: slanted({ w: 1.06, dx: -10 }, { top: 0.32, angle: 8 }),
    turn: -0.4,
    tilt: -6,
  },
  angry_glare: {
    tint: "amber",
    eyes: slanted({ dy: 3 }, { top: 0.4, angle: ANGRY }),
    tilt: -3,
    ring: { glow: 0.4, mode: "steady" },
  },
  speechless: {
    eyes: both({ h: 0.9, dy: 2, lid: { top: 0.5, bottom: 0.12 } }),
    glyphs: [{ k: "gloom_lines", slot: "ur" }],
  },
  side_eye: {
    eyes: both({ dx: 26, lid: { top: 0.22 } }),
    turn: 0.8,
  },
  shocked: {
    tint: "ivory",
    eyes: [{ shape: "dot" }, { shape: "dot" }],
    ring: { glow: 0.9, mode: "flash" },
  },
  dizzy_spiral: {
    eyes: [{ shape: "spiral" }, { shape: "spiral" }],
    tilt: 6,
  },
  nervous_sweat: {
    eyes: both({ w: 0.95, dx: 8, dy: 2 }),
    tilt: -4,
    glyphs: [{ k: "sweat_drop" }],
  },
  mischievous: {
    eyes: slanted({ dy: 2 }, { top: 0.26, angle: 8 }),
    tilt: 7,
  },
  relieved_sigh: {
    eyes: [{ shape: "arc_down" }, { shape: "arc_down" }],
    nod: -4,
    tilt: -4,
    glyphs: [{ k: "sigh_puff", slot: "ur" }],
  },

  // ---------------- Group 4: Desktop Companion & Daily Life (#37-#48) ----------------
  sleepy_drowsy: {
    eyes: slanted({ dy: 8 }, { top: 0.6, angle: -4 }),
    nod: 6,
    ambient: 0.88,
  },
  yawning: {
    eyes: [{ shape: "chevron" }, { shape: "chevron" }],
    nod: -8,
    tilt: 5,
    glyphs: [{ k: "corner_tear" }],
  },
  deep_snore: {
    eyes: [{ shape: "arc_down", dy: 10 }, { shape: "arc_down", dy: 10 }],
    nod: 8,
    breath: false,
    ambient: 0.84,
    glyphs: [{ k: "zzz", slot: "ur" }],
  },
  coffee_sip: {
    eyes: [{ shape: "arc_up" }, { shape: "arc_up" }],
    glyphs: [{ k: "coffee_cup", slot: "r" }],
  },
  munching: {
    eyes: [{ shape: "arc_up" }, { shape: "arc_up" }],
    glyphs: [{ k: "chew_cheeks" }],
  },
  sipping_straw: {
    eyes: both({ dx: 10, dy: 8, lid: { top: 0.18 } }),
    glyphs: [{ k: "straw_cup", slot: "r" }],
  },
  music_vibe: {
    eyes: [{ shape: "arc_up" }, { shape: "arc_up" }],
    glyphs: [{ k: "music_notes", slot: "r" }],
  },
  focus_glasses: {
    tint: "ivory",
    eyes: both({ h: 0.92 }),
    glyphs: [{ k: "glasses" }],
  },
  reading_scan: {
    eyes: both({ h: 0.9, dx: 10 }),
    glyphs: [{ k: "scan_trails" }],
  },
  pomodoro_timer: {
    eyes: both({ h: 0.95, dy: 8 }),
    glyphs: [{ k: "timer_clock", slot: "r" }],
  },
  celebrate_party: {
    tint: "ivory",
    eyes: [{ shape: "arc_up" }, { shape: "arc_up" }],
    glyphs: [{ k: "confetti", slot: "ur" }, { k: "confetti", slot: "r" }],
  },
  bored_sigh: {
    eyes: slanted({ w: 0.94, dy: -6 }, { top: 0.45, angle: -8 }),
    turn: -0.4,
    tilt: -6,
  },

  // ---------------- Group 5: Agent Work & Tool States (#49-#60) ----------------
  coding_terminal: {
    eyes: both({ h: 0.92, dy: 4 }),
    ring: { glow: 0.35, mode: "sweep" },
    glyphs: [{ k: "terminal_prompt", slot: "r" }],
  },
  searching_radar: {
    eyes: both({ w: 0.9, h: 0.9, dx: -6 }),
    glyphs: [{ k: "magnifier", slot: "r" }],
  },
  approval_ask: {
    eyes: both({ h: 1.08, dy: 3 }),
    tilt: 5,
    ring: { glow: 0.6, mode: "pulse" },
  },
  task_verified: {
    tint: "sage",
    eyes: [{ shape: "arc_up" }, { shape: "arc_up" }],
    ring: { glow: 0.6, mode: "steady" },
    glyphs: [{ k: "checkmark", slot: "r" }],
  },
  task_warning: {
    tint: "amber",
    eyes: both({ h: 0.95, lid: { top: 0.25 } }),
    ring: { glow: 0.8, mode: "flash" },
    glyphs: [{ k: "warning_bang", slot: "ur" }],
  },
  memory_recall: {
    eyes: both({ dx: 8, dy: -8 }),
    glyphs: [{ k: "memory_dots", slot: "ur" }],
  },
  memory_saved: {
    tint: "ivory",
    eyes: [{ shape: "arc_down", dy: 6 }, { shape: "arc_down", dy: 6 }],
    glyphs: [{ k: "forehead_star" }],
  },
  sync_pulse: {
    eyes: both({}),
    ring: { glow: 0.8, mode: "sweep" },
  },
  privacy_shield: {
    eyes: [{ shape: "line", dx: -6, opacity: 0.9 }, { shape: "line", dx: 6, opacity: 0.9 }],
    breath: false,
    ambient: 0.78,
  },
  rate_limited: {
    eyes: both({ h: 0.88, dy: 8, lid: { top: 0.52, bottom: 0.18 } }),
    glyphs: [{ k: "hourglass", slot: "r" }],
  },
  offline_lost: {
    eyes: both({ h: 0.94, dy: 4 }),
    ambient: 0.74,
    glyphs: [{ k: "offline_wave", slot: "ur" }],
  },
  night_watch: {
    eyes: both({ w: 0.5, h: 0.5 }),
    breath: false,
    ambient: 0.42,
  },

  // ---------------- Group 6: Smart Home & Weather (#61-#63) ----------------
  home_command: {
    eyes: both({ h: 1.02, dy: 4 }),
    ring: { glow: 0.6, mode: "pulse" },
    glyphs: [{ k: "wifi_arcs", slot: "ur" }],
  },
  weather_sunny: {
    tint: "amber",
    eyes: [{ shape: "arc_up", dy: 6 }, { shape: "arc_up", dy: 6 }],
    glyphs: [{ k: "sun_rays", slot: "ur" }],
  },
  weather_rain_chill: {
    tint: "mist",
    eyes: both({ h: 0.94, lid: { top: 0.2 } }),
    tilt: -3,
    glyphs: [{ k: "raindrops", slot: "ur" }, { k: "raindrops", slot: "r" }],
  },
};

export const FACE_EXPRESSION_IDS = Object.freeze(
  Object.keys(FACE_EXPRESSION_RECIPES) as CanonicalFaceExpression[],
);

const DYNAMIC_FACE_RECIPES = new Map<PluginFaceExpressionId, FaceExpressionRecipe>();

/**
 * Validates and registers a plugin-scoped flat primitive face recipe.
 * Preserves `FACE_EXPRESSION_RECIPES` immutability (63 canonical expressions) while allowing runtime extension.
 */
export function registerDynamicFaceRecipe(
  id: PluginFaceExpressionId,
  rawRecipe: Record<string, unknown> | FaceExpressionRecipe,
): () => void {
  const issue = validateDynamicFaceRecipeIssue(id, rawRecipe);
  if (issue) {
    throw createBareStageError({ stage: "face.registerRecipe", code: "ERR_INVALID_FACE_RECIPE", reason: issue });
  }
  DYNAMIC_FACE_RECIPES.set(id, rawRecipe as FaceExpressionRecipe);
  return () => {
    DYNAMIC_FACE_RECIPES.delete(id);
  };
}

export function clearDynamicFaceRecipe(id: PluginFaceExpressionId): void {
  DYNAMIC_FACE_RECIPES.delete(id);
}

export function resolveFaceExpressionRecipe(
  expression: FaceExpression,
): FaceExpressionRecipe {
  if (expression.startsWith("plugin:")) {
    return (
      DYNAMIC_FACE_RECIPES.get(expression as PluginFaceExpressionId) ??
      FACE_EXPRESSION_RECIPES.neutral
    );
  }
  return (
    FACE_EXPRESSION_RECIPES[expression as CanonicalFaceExpression] ??
    FACE_EXPRESSION_RECIPES.neutral
  );
}
