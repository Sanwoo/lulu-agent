import type theme from "../theme.json";
import {
  resolveFaceExpressionRecipe,
  type EyeSpec,
  type FaceExpression,
  type FaceExpressionRecipe,
  type FaceGlyphKind,
  type FaceTint,
  type GlyphSpec,
} from "./face-recipes";
import {
  BLINK_FLOOR,
  EYE,
  FACE_SPACE,
  GLYPH_CLIP,
  GLYPH_SCALE,
  HEAD,
  HORIZON,
  POSE,
  SLOTS,
  TEXTURE,
} from "./face-style";

export interface FaceGradient {
  addColorStop(offset: number, color: string): void;
}

export interface FaceCanvas {
  fillStyle: string | FaceGradient;
  strokeStyle: string | FaceGradient;
  lineWidth: number;
  lineCap: "butt" | "round" | "square";
  lineJoin: "bevel" | "round" | "miter";
  globalAlpha: number;
  save(): void;
  restore(): void;
  clearRect(x: number, y: number, width: number, height: number): void;
  fillRect(x: number, y: number, width: number, height: number): void;
  rect(x: number, y: number, width: number, height: number): void;
  translate(x: number, y: number): void;
  scale(sx: number, sy: number): void;
  rotate(radians: number): void;
  beginPath(): void;
  closePath(): void;
  clip(): void;
  fill(): void;
  stroke(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  quadraticCurveTo(cx: number, cy: number, x: number, y: number): void;
  bezierCurveTo(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number): void;
  arc(x: number, y: number, radius: number, start: number, end: number, counterclockwise?: boolean): void;
  ellipse(x: number, y: number, radiusX: number, radiusY: number, rotation: number,
    start: number, end: number, counterclockwise?: boolean): void;
  createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number): FaceGradient;
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): FaceGradient;
  roundRect(x: number, y: number, width: number, height: number, radius: number): void;
}

export interface FaceVisualState {
  expression: FaceExpression;
  gaze: { x: number; y: number };
  blinkProgress: number;
}

export type FaceTokenKey = keyof typeof theme.cssVars.light;
export type TokenResolver = (name: FaceTokenKey) => string;

/** 眼睛只用两种颜色：受光面与暗部。 */
interface TintPalette {
  core: string;
  edge: string;
}

export interface FaceInsets { top: number; right: number; bottom: number; left: number }

const ZERO_INSETS: FaceInsets = { top: 0, right: 0, bottom: 0, left: 0 };

/** 贴眼符号：它们是眼睛的一部分，允许进入玻璃面。 */
const EYE_RELATIVE_GLYPHS: ReadonlySet<FaceGlyphKind> = new Set<FaceGlyphKind>([
  "blush",
  "teardrop",
  "corner_tear",
  "sweat_drop",
  "glasses",
  "scan_trails",
  "under_arc",
  "chew_cheeks",
  "forehead_star",
]);

/** 叙事道具比情绪符号大一号，才像「手边的东西」。 */
const PROP_SCALE: Partial<Record<FaceGlyphKind, number>> = {
  coffee_cup: 1.45,
  straw_cup: 1.45,
  timer_clock: 1.45,
  terminal_prompt: 1.45,
  magnifier: 1.45,
  hourglass: 1.45,
};

interface AmbientKinematics {
  eyeDx: readonly [number, number];
  eyeDy: readonly [number, number];
}

const ZERO_KINEMATICS: AmbientKinematics = {
  eyeDx: [0, 0],
  eyeDy: [0, 0],
};

/** 新语法没有 `motion` 字段，微动由这几套配方在绘制层自行驱动。 */
const AMBIENT_EXPRESSIONS: ReadonlySet<string> = new Set<string>([
  "laughing",
  "excited_bounce",
  "dizzy_spiral",
  "munching",
  "sipping_straw",
  "music_vibe",
  "reading_scan",
]);

export function hasAmbientMotion(expression: FaceExpression): boolean {
  if (AMBIENT_EXPRESSIONS.has(expression)) return true;
  // 环形灯带本身就是过程反馈（呼吸 / 声纹 / 扫描），没有它 ticker 会停在 timeSec = 0，
  // 环光会被冻在某一帧，所以只要配方声明了会动的环光就必须持续出帧。
  const ring = resolveFaceExpressionRecipe(expression).ring;
  return ring !== undefined && ring.glow > 0 && ring.mode !== "steady";
}

/** 只有 pill / dot 参与眨眼；其它眼型是明确的静态符号。 */
export function normalizeBlinkProgress(state: FaceVisualState): number {
  const recipe = resolveFaceExpressionRecipe(state.expression);
  const allowsBlink = recipe.eyes.every((eye) => {
    const shape = eye.shape ?? "pill";
    return shape === "pill" || shape === "dot";
  });
  return allowsBlink ? clamp(state.blinkProgress, 0, 1) : 0;
}

function computeAmbientKinematics(
  expression: FaceExpression,
  timeSec: number,
): AmbientKinematics {
  if (timeSec <= 0) return ZERO_KINEMATICS;
  switch (expression) {
    case "laughing": {
      const hop = -Math.abs(Math.sin(timeSec * 6.4));
      return { eyeDx: [0, 0], eyeDy: [hop * 5.5, hop * 5.5] };
    }
    case "excited_bounce": {
      const hop = -Math.abs(Math.sin(timeSec * 5.2));
      return { eyeDx: [0, 0], eyeDy: [hop * 6, hop * 6] };
    }
    case "dizzy_spiral": {
      const ox = Math.sin(timeSec * 3.0) * 3.5;
      const oy = Math.sin(timeSec * 6.0) * 2.2;
      return { eyeDx: [ox, -ox], eyeDy: [oy, -oy] };
    }
    case "munching": {
      const chew = Math.sin(timeSec * 5.6);
      return { eyeDx: [0, 0], eyeDy: [chew * 1.2, chew * 1.2] };
    }
    case "sipping_straw": {
      const sip = Math.sin(timeSec * 3.4);
      return { eyeDx: [0, 0], eyeDy: [sip * 2, sip * 2] };
    }
    case "music_vibe": {
      const nod = Math.sin(timeSec * 3.8);
      const sway = Math.sin(timeSec * 1.9);
      return { eyeDx: [sway * 2.5, sway * 2.5], eyeDy: [nod * 3.4, nod * 3.4] };
    }
    case "reading_scan": {
      const p = (timeSec * 0.55) % 1;
      const reach = 14;
      let scanDx = 0;
      if (p < 0.42) {
        scanDx = reach * (p / 0.42);
      } else if (p < 0.58) {
        const r = (p - 0.42) / 0.16;
        scanDx = lerp(reach, -reach, 0.5 - 0.5 * Math.cos(r * Math.PI));
      } else {
        scanDx = -reach * (1 - (p - 0.58) / 0.42);
      }
      return { eyeDx: [scanDx, scanDx], eyeDy: [0, 0] };
    }
    default:
      return ZERO_KINEMATICS;
  }
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Number.isFinite(value)
    ? Math.max(minimum, Math.min(maximum, value))
    : minimum;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function easeOutCubic(t: number): number {
  const u = 1 - clamp(t, 0, 1);
  return 1 - u * u * u;
}

const CSS_RGBA_CACHE = new Map<string, [number, number, number, number] | null>();

function parseCssRgba(input: string): [number, number, number, number] | null {
  const s = input.trim();
  if (CSS_RGBA_CACHE.has(s)) return CSS_RGBA_CACHE.get(s)!;
  let parsed: [number, number, number, number] | null = null;
  if (s.startsWith("#")) {
    const hex = s.slice(1);
    if (hex.length === 3) {
      parsed = [
        parseInt(hex[0] + hex[0], 16),
        parseInt(hex[1] + hex[1], 16),
        parseInt(hex[2] + hex[2], 16),
        1,
      ];
    } else if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b) && Number.isFinite(a)) {
        parsed = [r, g, b, a];
      }
    }
  } else {
    const m = s.match(
      /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i,
    );
    if (m) {
      parsed = [
        Number(m[1]),
        Number(m[2]),
        Number(m[3]),
        m[4] !== undefined ? Number(m[4]) : 1,
      ];
    }
  }
  if (CSS_RGBA_CACHE.size >= 128) CSS_RGBA_CACHE.clear();
  CSS_RGBA_CACHE.set(s, parsed);
  return parsed;
}

function mixCssColor(a: string, b: string, t: number): string {
  if (t <= 0 || a === b) return a;
  if (t >= 1) return b;
  const ca = parseCssRgba(a);
  const cb = parseCssRgba(b);
  if (!ca || !cb) return t < 0.5 ? a : b;
  const r = Math.round(lerp(ca[0], cb[0], t));
  const g = Math.round(lerp(ca[1], cb[1], t));
  const bl = Math.round(lerp(ca[2], cb[2], t));
  const al = clamp(lerp(ca[3], cb[3], t), 0, 1);
  return `rgba(${r},${g},${bl},${al.toFixed(3)})`;
}

/** 把任意语义色按倍率压低不透明度，用于克制地交代哑光轮廓。 */
function withAlpha(color: string, factor: number): string {
  if (!(factor < 1)) return color;
  const parsed = parseCssRgba(color);
  if (!parsed) return color;
  const [r, g, b, a] = parsed;
  return `rgba(${r},${g},${b},${clamp(a * Math.max(0, factor), 0, 1).toFixed(3)})`;
}

function mixTintPalette(a: TintPalette, b: TintPalette, t: number): TintPalette {
  if (t <= 0) return a;
  if (t >= 1) return b;
  return {
    core: mixCssColor(a.core, b.core, t),
    edge: mixCssColor(a.edge, b.edge, t),
  };
}

function resolveTintPalette(
  tint: FaceTint,
  resolveToken: TokenResolver,
): TintPalette {
  switch (tint) {
    case "coral":
      return { core: resolveToken("face-coral-core"), edge: resolveToken("face-coral-edge") };
    case "ivory":
      return { core: resolveToken("face-ivory-core"), edge: resolveToken("face-ivory-edge") };
    case "amber":
      return { core: resolveToken("face-amber-core"), edge: resolveToken("face-amber-edge") };
    case "sage":
      return { core: resolveToken("face-sage-core"), edge: resolveToken("face-sage-edge") };
    case "rose":
      return { core: resolveToken("face-rose-core"), edge: resolveToken("face-rose-edge") };
    case "mist":
      return { core: resolveToken("face-mist-core"), edge: resolveToken("face-mist-edge") };
    case "warm":
    default:
      return { core: resolveToken("eye-core"), edge: resolveToken("eye-edge") };
  }
}

/**
 * Renders the full-screen OLED ambient backdrop (92x50 fine matte grain + bottom horizon glow)
 * independently so StageFace keeps background depth anchored when LULU's face scales/glides.
 */
export function drawStageAmbientBackdrop(
  cx: FaceCanvas,
  size: { width: number; height: number },
  resolveToken: TokenResolver,
  insets: FaceInsets = ZERO_INSETS,
): void {
  const faceWidth = Math.max(0, size.width - insets.left - insets.right);
  const faceHeight = Math.max(0, size.height - insets.top - insets.bottom);
  const faceCenterX = insets.left + faceWidth / 2;

  // 细密磨砂颗粒：像器物表面的哑光喷砂，而不是均匀的"科技点阵"。
  cx.fillStyle = withAlpha(resolveToken("face-texture"), TEXTURE.alpha);
  for (let row = 0; row < TEXTURE.rows; row++) {
    for (let col = 0; col < TEXTURE.columns; col++) {
      cx.fillRect(
        ((col + 0.5) * size.width) / TEXTURE.columns,
        ((row + 0.5) * size.height) / TEXTURE.rows,
        TEXTURE.dot,
        TEXTURE.dot,
      );
    }
  }

  const horizonRadiusX = Math.min(HORIZON.maxWidth, size.width * HORIZON.widthRatio);
  if (horizonRadiusX > 10) {
    cx.save();
    cx.translate(faceCenterX, insets.top + faceHeight);
    cx.scale(1, HORIZON.flatten / horizonRadiusX);
    const horizon = cx.createRadialGradient(0, 0, 0, 0, 0, horizonRadiusX);
    horizon.addColorStop(0, withAlpha(resolveToken("horizon-core"), HORIZON.strength));
    horizon.addColorStop(0.48, withAlpha(resolveToken("horizon-mid"), HORIZON.strength));
    horizon.addColorStop(1, resolveToken("horizon-zero"));
    cx.fillStyle = horizon;
    traceCircle(cx, 0, 0, horizonRadiusX);
    cx.fill();
    cx.restore();
  }
}

interface DrawPose {
  tilt: number;
  nod: number;
  turn: number;
}

interface DrawRing {
  glow: number;
  mode: NonNullable<FaceExpressionRecipe["ring"]>["mode"];
  /** 0..1，随时间变化的亮度系数。 */
  level: number;
  /** sweep 模式的旋转相位（弧度）。 */
  phase: number;
}

interface DrawEnvironment {
  pose: DrawPose;
  gaze: { x: number; y: number };
  blink: number;
  ambient: number;
  palette: TintPalette;
  ring: DrawRing | null;
  resolveToken: TokenResolver;
}

function ringLevelFor(
  mode: string,
  timeSec: number,
): { level: number; phase: number } {
  if (timeSec <= 0) return { level: 1, phase: 0 };
  switch (mode) {
    case "pulse":
      return { level: 0.62 + 0.38 * Math.sin(timeSec * 2.4), phase: 0 };
    case "voice":
      return { level: 0.45 + 0.55 * Math.abs(Math.sin(timeSec * 7.3) * Math.sin(timeSec * 3.1)), phase: 0 };
    case "flash":
      return { level: 0.55 + 0.45 * Math.abs(Math.sin(timeSec * 5.5)), phase: 0 };
    case "sweep":
      return { level: 1, phase: timeSec * 1.7 };
    default:
      return { level: 1, phase: 0 };
  }
}

/**
 * Pure transition renderer interpolating continuously between `fromState` and `toState`
 * across `progress` in [0, 1] (kinematic eye glide + pose interpolation),
 * plus optional `timeSec` for continuous ambient micro-animations.
 */
export function drawRobotFaceTransition(
  cx: FaceCanvas,
  size: { width: number; height: number },
  fromState: FaceVisualState,
  toState: FaceVisualState,
  progress: number,
  poseProgress: number,
  shift: { dx: number; dy: number },
  resolveToken: TokenResolver,
  insets: FaceInsets = ZERO_INSETS,
  timeSec = 0,
  skipBackdrop = false,
): void {
  const u = clamp(progress, 0, 1);
  const pu = Number.isFinite(poseProgress) ? poseProgress : u;
  const safeTime = Number.isFinite(timeSec) && timeSec > 0 ? timeSec : 0;
  const fromRecipe = resolveFaceExpressionRecipe(fromState.expression);
  const toRecipe = resolveFaceExpressionRecipe(toState.expression);
  const fromKin = computeAmbientKinematics(fromState.expression, safeTime);
  const toKin =
    fromState.expression === toState.expression
      ? fromKin
      : computeAmbientKinematics(toState.expression, safeTime);

  const fromTint = fromRecipe.tint ?? "warm";
  const toTint = toRecipe.tint ?? "warm";
  const fromPalette = resolveTintPalette(fromTint, resolveToken);
  const toPalette =
    fromTint === toTint ? fromPalette : resolveTintPalette(toTint, resolveToken);
  const palette = fromTint === toTint ? toPalette : mixTintPalette(fromPalette, toPalette, u);

  const fromAmbient = clamp(fromRecipe.ambient ?? 1, 0.1, 1);
  const toAmbient = clamp(toRecipe.ambient ?? 1, 0.1, 1);
  const ambient = lerp(fromAmbient, toAmbient, u);

  const fromBlink = normalizeBlinkProgress(fromState);
  const toBlink = normalizeBlinkProgress(toState);
  const blink = lerp(fromBlink, toBlink, u);

  const fromGazeX = clamp(fromState.gaze.x, -1, 1);
  const toGazeX = clamp(toState.gaze.x, -1, 1);
  const gazeX = lerp(fromGazeX, toGazeX, u);

  // 运行时 y 约定：-1 向下、1 向上；绘制坐标 y 向下，所以先取反。
  const fromGazeY = -clamp(fromState.gaze.y, -1, 1);
  const toGazeY = -clamp(toState.gaze.y, -1, 1);
  const gazeY = lerp(fromGazeY, toGazeY, u);

  const pose: DrawPose = {
    tilt: lerp(fromRecipe.tilt ?? 0, toRecipe.tilt ?? 0, pu),
    nod: lerp(fromRecipe.nod ?? 0, toRecipe.nod ?? 0, pu),
    turn: lerp(fromRecipe.turn ?? 0, toRecipe.turn ?? 0, pu),
  };

  const fromRing = fromRecipe.ring ?? { glow: 0, mode: "steady" as const };
  const toRing = toRecipe.ring ?? { glow: 0, mode: "steady" as const };
  const ringGlow = lerp(fromRing.glow, toRing.glow, u);
  const ringMode = u < 0.45 ? fromRing.mode : toRing.mode;
  const ringTiming = ringLevelFor(ringMode, safeTime);
  const ring: DrawRing | null =
    ringGlow > 0
      ? { glow: ringGlow, mode: ringMode, level: ringTiming.level, phase: ringTiming.phase }
      : null;

  const env: DrawEnvironment = {
    pose,
    gaze: { x: gazeX, y: gazeY },
    blink,
    ambient,
    palette,
    ring,
    resolveToken,
  };

  const shiftX = clamp(shift.dx, -6, 6);
  const shiftY = clamp(shift.dy, -6, 6);
  const faceWidth = Math.max(0, size.width - insets.left - insets.right);
  const faceHeight = Math.max(0, size.height - insets.top - insets.bottom);
  const faceCenterX = insets.left + faceWidth / 2;
  const faceCenterY = insets.top + faceHeight / 2;
  const scale = Math.max(
    0.01,
    Math.min(1.08, (faceWidth - 32) / FACE_SPACE.width, (faceHeight - 80) / FACE_SPACE.height),
  );

  cx.clearRect(0, 0, size.width, size.height);

  if (!skipBackdrop) {
    drawStageAmbientBackdrop(cx, size, resolveToken, insets);
  }

  cx.save();
  cx.translate(
    faceCenterX - (FACE_SPACE.width / 2) * scale + shiftX,
    faceCenterY - (FACE_SPACE.height / 2) * scale + shiftY,
  );
  cx.scale(scale, scale);

  const eyeMetrics: EyeMetrics[] = [];

  cx.save();
  applyPoseTransform(cx, pose);
  drawHead(cx, env);

  // 玻璃面内：只有眼睛与贴眼符号。
  cx.save();
  traceCircle(cx, HEAD.centerX, HEAD.centerY, HEAD.glassRadius);
  cx.clip();
  for (let index = 0; index < 2; index++) {
    eyeMetrics[index] = drawTransitionEye(
      cx,
      index,
      fromRecipe.eyes[index],
      toRecipe.eyes[index],
      fromKin,
      toKin,
      env,
      u,
    );
  }
  const fromInner = (fromRecipe.glyphs ?? []).filter((glyph) => EYE_RELATIVE_GLYPHS.has(glyph.k));
  const toInner = (toRecipe.glyphs ?? []).filter((glyph) => EYE_RELATIVE_GLYPHS.has(glyph.k));
  const allInner = new Map<string, GlyphSpec>();
  for (const glyph of [...fromInner, ...toInner]) allInner.set(glyphKey(glyph), glyph);
  for (const glyph of allInner.values()) {
    const inFrom = fromInner.some((g) => glyphKey(g) === glyphKey(glyph));
    const inTo = toInner.some((g) => glyphKey(g) === glyphKey(glyph));
    let alpha = ambient;
    let glyphPalette = palette;
    if (inFrom && !inTo) {
      alpha = fromAmbient * (1 - clamp(u / 0.5, 0, 1));
      glyphPalette = fromPalette;
    } else if (!inFrom && inTo) {
      alpha = toAmbient * clamp((u - 0.24) / 0.76, 0, 1);
      glyphPalette = toPalette;
    }
    if (alpha <= 0.005) continue;
    drawGlyph(cx, glyph, eyeMetrics, alpha, glyphPalette, resolveToken);
  }
  cx.restore();
  cx.restore();

  // 玻璃面外：外侧情绪符号与道具。跟随头部姿态，但裁切框固定在屏幕坐标。
  cx.save();
  cx.beginPath();
  cx.rect(GLYPH_CLIP.minX, 0, GLYPH_CLIP.maxX - GLYPH_CLIP.minX, FACE_SPACE.height);
  cx.clip();
  cx.save();
  applyPoseTransform(cx, pose);
  const fromGlyphs = (fromRecipe.glyphs ?? []).filter((glyph) => !EYE_RELATIVE_GLYPHS.has(glyph.k));
  const toGlyphs = (toRecipe.glyphs ?? []).filter((glyph) => !EYE_RELATIVE_GLYPHS.has(glyph.k));
  const allOuter = new Map<string, GlyphSpec>();
  for (const glyph of [...fromGlyphs, ...toGlyphs]) allOuter.set(glyphKey(glyph), glyph);
  for (const glyph of allOuter.values()) {
    const inFrom = fromGlyphs.some((g) => glyphKey(g) === glyphKey(glyph));
    const inTo = toGlyphs.some((g) => glyphKey(g) === glyphKey(glyph));
    let alpha = ambient;
    let offsetY = 0;
    let glyphPalette = palette;
    if (inFrom && !inTo) {
      const outT = clamp(u / 0.5, 0, 1);
      alpha = fromAmbient * (1 - outT);
      offsetY = -8 * outT;
      glyphPalette = fromPalette;
    } else if (!inFrom && inTo) {
      const inT = clamp((u - 0.24) / 0.76, 0, 1);
      alpha = toAmbient * inT;
      offsetY = 8 * (1 - inT);
      glyphPalette = toPalette;
    }
    if (alpha <= 0.005) continue;
    if (offsetY !== 0) {
      cx.save();
      cx.translate(0, offsetY);
      drawGlyph(cx, glyph, eyeMetrics, alpha, glyphPalette, resolveToken);
      cx.restore();
    } else {
      drawGlyph(cx, glyph, eyeMetrics, alpha, glyphPalette, resolveToken);
    }
  }
  cx.restore();
  cx.restore();

  cx.restore();
}

function applyPoseTransform(cx: FaceCanvas, pose: DrawPose): void {
  cx.translate(
    HEAD.centerX + pose.turn * POSE.turnShift,
    HEAD.centerY + pose.nod,
  );
  cx.rotate((pose.tilt * Math.PI) / 180);
  cx.translate(-HEAD.centerX, -HEAD.centerY);
}

function glyphKey(glyph: GlyphSpec): string {
  return `${glyph.k}|${glyph.slot ?? ""}`;
}

/**
 * 圆形头部：哑光金属环 + 深色玻璃面，按固定左上光向分七层绘制。
 * 光向不随歪斜转动：把渐变方向反向转回去，环才像真的在转。
 */
function drawHead(cx: FaceCanvas, env: DrawEnvironment): void {
  const { centerX: cx0, centerY: cy0, bodyRadius: R, glassRadius: G } = HEAD;
  const tiltRad = (-env.pose.tilt * Math.PI) / 180;
  const cs = Math.cos(tiltRad);
  const sn = Math.sin(tiltRad);
  const at = (ox: number, oy: number): [number, number] => [
    cx0 + ox * cs - oy * sn,
    cy0 + ox * sn + oy * cs,
  ];
  const [lx, ly] = at(-R * 0.72, -R * 0.72);
  const [hx, hy] = at(R * 0.72, R * 0.72);

  // 1. 金属环（哑光拉丝）：左上受光、右下沉暗，环本身不发光。
  const body = cx.createLinearGradient(lx, ly, hx, hy);
  body.addColorStop(0, env.resolveToken("face-bezel-hi"));
  body.addColorStop(0.48, env.resolveToken("face-bezel-mid"));
  body.addColorStop(1, env.resolveToken("face-bezel-lo"));
  cx.fillStyle = body;
  traceCircle(cx, cx0, cy0, R);
  cx.fill();

  // 2. 外沿倒角：只交代环有厚度，不画整圈描边。
  const edge = cx.createLinearGradient(lx, ly, hx, hy);
  edge.addColorStop(0, env.resolveToken("face-bezel-edge"));
  edge.addColorStop(0.55, "rgba(0, 0, 0, 0)");
  cx.strokeStyle = edge;
  cx.lineWidth = 2;
  traceCircle(cx, cx0, cy0, R - 1);
  cx.stroke();

  // 3. 环光：环正中一圈光导，承担聆听 / 说话 / 思考的过程反馈。
  if (env.ring && env.ring.glow > 0) {
    const level = Math.min(1, env.ring.glow * env.ring.level);
    const mid = (R + G) / 2;
    const width = 5;
    cx.save();
    cx.strokeStyle = env.palette.core;
    cx.lineCap = "round";
    if (env.ring.mode === "sweep") {
      const start = env.ring.phase;
      for (let i = 0; i < 7; i++) {
        cx.globalAlpha = level * (1 - i / 7);
        cx.lineWidth = width * (1 - i * 0.06);
        cx.beginPath();
        cx.arc(cx0, cy0, mid, start - i * 0.14, start - i * 0.14 + 0.85);
        cx.stroke();
      }
    } else {
      cx.globalAlpha = level;
      cx.lineWidth = width;
      traceCircle(cx, cx0, cy0, mid);
      cx.stroke();
    }
    cx.restore();
  }

  // 4. 玻璃面：比舞台更黑，玻璃是「沉」在环里的。
  const [gx, gy] = at(-G * 0.22, -G * 0.32);
  const glass = cx.createRadialGradient(gx, gy, 0, cx0, cy0, G * 1.08);
  glass.addColorStop(0, env.resolveToken("stage-window-top"));
  glass.addColorStop(0.52, env.resolveToken("stage-window-mid"));
  glass.addColorStop(1, env.resolveToken("stage-window-bottom"));
  cx.fillStyle = glass;
  traceCircle(cx, cx0, cy0, G);
  cx.fill();

  cx.save();
  traceCircle(cx, cx0, cy0, G);
  cx.clip();

  // 5. 环投在玻璃上的暗边：只压左上内沿一圈，不做成碗。
  const [sx, sy] = at(G * 0.06, G * 0.08);
  const shadow = cx.createRadialGradient(sx, sy, G * 0.86, cx0, cy0, G * 1.01);
  shadow.addColorStop(0, "rgba(0, 0, 0, 0)");
  shadow.addColorStop(1, "rgba(0, 0, 0, 0.62)");
  cx.fillStyle = shadow;
  cx.fillRect(cx0 - G, cy0 - G, G * 2, G * 2);

  // 6. 玻璃受光：左上一小片，不外扩成光晕。
  const [shx, shy] = at(-G * 0.34, -G * 0.42);
  const sheen = cx.createRadialGradient(shx, shy, 0, shx, shy, G * 0.9);
  const light = env.resolveToken("stage-window-light");
  sheen.addColorStop(0, light);
  sheen.addColorStop(0.44, withAlpha(light, 0.35));
  sheen.addColorStop(1, "rgba(0, 0, 0, 0)");
  cx.fillStyle = sheen;
  cx.fillRect(cx0 - G, cy0 - G, G * 2, G * 2);
  cx.restore();

  // 7. 内沿倒角：右下内缘一条极淡亮线，交代环的内侧厚度。
  const inner = cx.createLinearGradient(lx, ly, hx, hy);
  inner.addColorStop(0, "rgba(0, 0, 0, 0)");
  inner.addColorStop(1, env.resolveToken("face-bezel-edge"));
  cx.strokeStyle = inner;
  cx.lineWidth = 1.6;
  traceCircle(cx, cx0, cy0, G + 0.8);
  cx.stroke();
}

/* ---------------------------------------------------------------- 眼睛 */

export interface EyeMetrics {
  x: number;
  y: number;
  ax: number;
  ay: number;
  /** 眼睛当前的横向半轴（含眨眼展宽）。 */
  a: number;
  /** 眼睛当前的纵向半轴（含眨眼压扁）。 */
  b: number;
}

/** 超椭圆轮廓：没有任何直边，曲率沿轮廓连续变化。 */
function traceSuperellipse(
  cx: FaceCanvas,
  x: number,
  y: number,
  a: number,
  b: number,
  n: number,
): void {
  const steps = 96;
  cx.beginPath();
  for (let i = 0; i <= steps; i++) {
    const t = (i / steps) * Math.PI * 2;
    const c = Math.cos(t);
    const s = Math.sin(t);
    const px = x + a * Math.sign(c) * Math.pow(Math.abs(c), 2 / n);
    const py = y + b * Math.sign(s) * Math.pow(Math.abs(s), 2 / n);
    if (i === 0) cx.moveTo(px, py);
    else cx.lineTo(px, py);
  }
  cx.closePath();
}

function traceCircle(cx: FaceCanvas, x: number, y: number, r: number): void {
  cx.beginPath();
  cx.arc(x, y, r, 0, Math.PI * 2);
}

/** 哑光柔边：由外向内叠若干层同形轮廓，逐层加不透明度，不画描边。 */
function fillMatte(
  cx: FaceCanvas,
  trace: (scale: number) => void,
  opacity: number,
): void {
  const layers = EYE.layers;
  const coverage = Math.min(1, Math.max(0, opacity) * EYE.bodyCoverage);
  if (coverage <= 0) return;
  const layerAlpha = 1 - Math.pow(1 - coverage, 1 / layers);
  for (let i = layers - 1; i >= 0; i--) {
    const inset = (i / (layers - 1)) * EYE.softness;
    cx.globalAlpha = layerAlpha;
    trace(1 - inset);
    cx.fill();
  }
  cx.globalAlpha = opacity;
}

function matteGradient(
  cx: FaceCanvas,
  x: number,
  y: number,
  a: number,
  b: number,
  palette: TintPalette,
  tiltRad: number,
): FaceGradient {
  // 受光方向固定在屏幕左上方：头部歪斜时眼睛的受光不跟着转。
  const cs = Math.cos(tiltRad);
  const sn = Math.sin(tiltRad);
  const fx = -a * 0.34 * cs + b * 0.52 * sn;
  const fy = -a * 0.34 * sn - b * 0.52 * cs;
  const ex = a * 0.1 * cs - b * 0.12 * sn;
  const ey = a * 0.1 * sn + b * 0.12 * cs;
  const g = cx.createRadialGradient(x + fx, y + fy, 0, x + ex, y + ey, Math.max(a, b) * 1.42);
  g.addColorStop(0, palette.core);
  g.addColorStop(0.52, palette.core);
  g.addColorStop(1, palette.edge);
  return g;
}

/**
 * 眼睛外缘到头部圆心的最大距离。
 * 对凸形状，max|p − 圆心| = max over 方向 v (v·眼心偏移 + 支撑函数(v))，这里按 96 个方向采样。
 */
export function eyeReach(ox: number, oy: number, a: number, b: number): number {
  const np = EYE.exponent / (EYE.exponent - 1);
  let best = 0;
  for (let i = 0; i < 96; i++) {
    const ang = (i / 96) * Math.PI * 2;
    const vx = Math.cos(ang);
    const vy = Math.sin(ang);
    const support = Math.pow(Math.pow(Math.abs(vx * a), np) + Math.pow(Math.abs(vy * b), np), 1 / np);
    const reach = vx * ox + vy * oy + support;
    if (reach > best) best = reach;
  }
  return best;
}

/** 各眼型的真实外延（半宽、半高），夹紧时按它算，不按 pill 一刀切。 */
export function eyeExtents(shape: EyeSpec["shape"], w: number, h: number): [number, number] {
  const m = Math.min(w, h);
  switch (shape) {
    case "dot":
      return [m * 0.92, m * 0.92];
    case "heart":
      return [m * 1.25 * 1.25, m * 1.25 * 1.05];
    case "star":
      return [m * 1.3, m * 1.3];
    case "line":
      return [w * 1.05 + 3.5, 3.5];
    case "arc_up":
    case "arc_down":
      return [w * 1.05 + 5.5, h * 0.34 * 1.2 + 5.5];
    case "chevron":
      return [w * 0.95 + 5, h * 0.5 + 5];
    case "spiral":
      return [m * 0.98 + 3, m * 0.98 + 3];
    default:
      // pill：横向按眨眼时的最大展宽算。
      return [w * 1.06, h];
  }
}

/**
 * 把眼睛夹回玻璃面内。超出 `glassRadius - glassMargin` 时沿径向把眼心拉回来（二分求最小位移）。
 */
export function containEye(x: number, y: number, a: number, b: number): { x: number; y: number } {
  const ox = x - HEAD.centerX;
  const oy = y - HEAD.centerY;
  const limit = HEAD.glassRadius - EYE.glassMargin;
  if (Math.hypot(ox, oy) + Math.max(a, b) <= limit) return { x, y };
  if (eyeReach(ox, oy, a, b) <= limit) return { x, y };
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 18; i++) {
    const k = (lo + hi) / 2;
    if (eyeReach(ox * k, oy * k, a, b) > limit) hi = k;
    else lo = k;
  }
  return { x: HEAD.centerX + ox * lo, y: HEAD.centerY + oy * lo };
}

function interpolateEyeSpec(from: EyeSpec, to: EyeSpec, u: number): EyeSpec {
  return {
    shape: u < 0.45 ? from.shape : to.shape,
    w: lerp(from.w ?? 1, to.w ?? 1, u),
    h: lerp(from.h ?? 1, to.h ?? 1, u),
    dx: lerp(from.dx ?? 0, to.dx ?? 0, u),
    dy: lerp(from.dy ?? 0, to.dy ?? 0, u),
    opacity: lerp(from.opacity ?? 1, to.opacity ?? 1, u),
    lid: from.lid || to.lid
      ? {
        top: lerp(from.lid?.top ?? 0, to.lid?.top ?? 0, u),
        bottom: lerp(from.lid?.bottom ?? 0, to.lid?.bottom ?? 0, u),
        angle: lerp(from.lid?.angle ?? 0, to.lid?.angle ?? 0, u),
      }
      : undefined,
  };
}

function drawTransitionEye(
  cx: FaceCanvas,
  index: number,
  fromSpec: EyeSpec,
  toSpec: EyeSpec,
  fromKin: AmbientKinematics,
  toKin: AmbientKinematics,
  env: DrawEnvironment,
  u: number,
): EyeMetrics {
  const fromShape = fromSpec.shape ?? "pill";
  const toShape = toSpec.shape ?? "pill";
  const kinX = lerp(fromKin.eyeDx[index], toKin.eyeDx[index], u);
  const kinY = lerp(fromKin.eyeDy[index], toKin.eyeDy[index], u);

  if (fromShape === toShape) {
    return drawEye(cx, index, interpolateEyeSpec(fromSpec, toSpec, u), env, {
      kinDx: kinX,
      kinDy: kinY,
      alphaScale: 1,
    });
  }

  const outAlpha = 1 - u;
  const inAlpha = u;
  const fromMetrics = drawEye(cx, index, fromSpec, env, {
    kinDx: fromKin.eyeDx[index],
    kinDy: fromKin.eyeDy[index],
    alphaScale: outAlpha,
  });
  const toMetrics = drawEye(cx, index, toSpec, env, {
    kinDx: toKin.eyeDx[index],
    kinDy: toKin.eyeDy[index],
    alphaScale: inAlpha,
  });
  return u < 0.5 ? fromMetrics : toMetrics;
}

function drawEye(
  cx: FaceCanvas,
  index: number,
  spec: EyeSpec,
  env: DrawEnvironment,
  extra: { kinDx: number; kinDy: number; alphaScale: number },
): EyeMetrics {
  const anchor = EYE.anchors[index];
  const shape = spec.shape ?? "pill";
  const w = (spec.w ?? 1) * EYE.halfWidth;
  const h = (spec.h ?? 1) * EYE.halfHeight;
  let x = anchor.x + (spec.dx ?? 0) + extra.kinDx + env.gaze.x * EYE.gazeX + env.pose.turn * POSE.turnParallax;
  let y = anchor.y + (spec.dy ?? 0) + extra.kinDy + env.gaze.y * EYE.gazeY;
  const opacity = (spec.opacity ?? 1) * env.ambient * extra.alphaScale;
  const stroke = env.palette.core;
  const extents = eyeExtents(shape, w, h);
  const clamped = containEye(x, y, extents[0], extents[1]);
  x = clamped.x;
  y = clamped.y;

  if (shape === "line") {
    cx.save();
    cx.strokeStyle = stroke;
    cx.globalAlpha = opacity;
    cx.lineCap = "round";
    cx.lineWidth = 7;
    cx.beginPath();
    cx.moveTo(x - w * 1.05, y);
    cx.lineTo(x + w * 1.05, y);
    cx.stroke();
    cx.restore();
    return { x, y, ax: anchor.x, ay: anchor.y, a: w, b: h };
  }

  if (shape === "arc_up" || shape === "arc_down") {
    // 笑弧 ⌒ / 闭眼弧 ︶：与眼睛同宽，弧高约眼高的 0.34，线宽与眼体量感匹配。
    cx.save();
    cx.strokeStyle = stroke;
    cx.globalAlpha = opacity;
    cx.lineCap = "round";
    cx.lineWidth = 11;
    const half = w * 1.05;
    const sag = h * 0.34;
    cx.beginPath();
    if (shape === "arc_up") {
      cx.moveTo(x - half, y + sag * 0.5);
      cx.quadraticCurveTo(x, y - sag * 1.2, x + half, y + sag * 0.5);
    } else {
      cx.moveTo(x - half, y - sag * 0.3);
      cx.quadraticCurveTo(x, y + sag * 1.2, x + half, y - sag * 0.3);
    }
    cx.stroke();
    cx.restore();
    return { x, y, ax: anchor.x, ay: anchor.y, a: w, b: h };
  }

  if (shape === "chevron") {
    // ><：左眼「>」、右眼「<」。
    cx.save();
    cx.strokeStyle = stroke;
    cx.globalAlpha = opacity;
    cx.lineCap = "round";
    cx.lineJoin = "round";
    cx.lineWidth = 10;
    const dir = index === 0 ? 1 : -1;
    const half = w * 0.95;
    const rise = h * 0.5;
    cx.beginPath();
    cx.moveTo(x - dir * half * 0.6, y - rise);
    cx.lineTo(x + dir * half * 0.7, y);
    cx.lineTo(x - dir * half * 0.6, y + rise);
    cx.stroke();
    cx.restore();
    return { x, y, ax: anchor.x, ay: anchor.y, a: w, b: h };
  }

  if (shape === "spiral") {
    cx.save();
    cx.strokeStyle = stroke;
    cx.globalAlpha = opacity;
    cx.lineCap = "round";
    cx.lineWidth = 6;
    cx.beginPath();
    const turns = 2.4;
    const steps = 80;
    for (let i = 0; i <= steps; i++) {
      const p = i / steps;
      const ang = p * turns * Math.PI * 2;
      const r = (0.16 + p * 0.84) * Math.min(w, h) * 0.98;
      const px = x + Math.cos(ang) * r;
      const py = y + Math.sin(ang) * r;
      if (i === 0) cx.moveTo(px, py);
      else cx.lineTo(px, py);
    }
    cx.stroke();
    cx.restore();
    return { x, y, ax: anchor.x, ay: anchor.y, a: w, b: h };
  }

  // 填充型眼：pill / dot / heart / star
  const blinkSquash = shape === "pill" || shape === "dot"
    ? Math.max(BLINK_FLOOR, 1 - env.blink * (1 - BLINK_FLOOR))
    : 1;
  const blinkOpacity = shape === "pill" || shape === "dot" ? 1 - env.blink * 0.35 : 1;
  const a = w * (1 + env.blink * 0.06);
  const b = h * blinkSquash;

  cx.save();
  cx.globalAlpha = opacity * blinkOpacity;

  // 眼睑遮罩：按眼高比例裁切，angle 绕眼心旋转。
  // 眼睑边缘是一条微弧而不是直线：直线会把眼睛切成像被咬掉一口的形状。
  if (spec.lid) {
    const top = Math.min(0.85, Math.max(0, spec.lid.top ?? 0));
    const bottom = Math.min(0.85, Math.max(0, spec.lid.bottom ?? 0));
    const half = w * 1.7;
    const yTop = top > 0 ? -h + top * 2 * h : -h * 1.7;
    const yBottom = bottom > 0 ? h - bottom * 2 * h : h * 1.7;
    const sag = h * 0.2;
    cx.translate(x, y);
    if (spec.lid.angle) cx.rotate((spec.lid.angle * Math.PI) / 180);
    cx.beginPath();
    cx.moveTo(-half, yTop);
    cx.quadraticCurveTo(0, yTop + (top > 0 ? sag * 2 : 0), half, yTop);
    cx.lineTo(half, yBottom);
    cx.quadraticCurveTo(0, yBottom - (bottom > 0 ? sag * 2 : 0), -half, yBottom);
    cx.closePath();
    cx.clip();
    cx.translate(-x, -y);
  }

  cx.fillStyle = matteGradient(cx, x, y, a, b, env.palette, (-env.pose.tilt * Math.PI) / 180);

  if (shape === "pill") {
    fillMatte(cx, (scale) => traceSuperellipse(cx, x, y, a * scale, b * scale, EYE.exponent), opacity * blinkOpacity);
  } else if (shape === "dot") {
    const r = Math.min(a, b) * 0.92;
    fillMatte(cx, (scale) => traceCircle(cx, x, y, r * scale), opacity * blinkOpacity);
  } else if (shape === "heart") {
    const s = Math.min(a, b) * 1.25;
    fillMatte(cx, (scale) => traceHeart(cx, x, y + s * 0.08, s * scale), opacity * blinkOpacity);
  } else if (shape === "star") {
    const r = Math.min(a, b) * 1.3;
    fillMatte(cx, (scale) => traceFourStar(cx, x, y, r * scale), opacity * blinkOpacity);
  }
  cx.restore();
  return { x, y, ax: anchor.x, ay: anchor.y, a, b };
}

/* ------------------------------------------------------------ 符号形状 */

function traceHeart(cx: FaceCanvas, x: number, y: number, s: number): void {
  cx.beginPath();
  cx.moveTo(x, y + s * 0.62);
  cx.bezierCurveTo(x - s * 1.25, y - s * 0.18, x - s * 0.62, y - s * 1.05, x, y - s * 0.34);
  cx.bezierCurveTo(x + s * 0.62, y - s * 1.05, x + s * 1.25, y - s * 0.18, x, y + s * 0.62);
  cx.closePath();
}

function traceFourStar(cx: FaceCanvas, x: number, y: number, r: number): void {
  const k = r * 0.26;
  cx.beginPath();
  cx.moveTo(x, y - r);
  cx.quadraticCurveTo(x + k, y - k, x + r, y);
  cx.quadraticCurveTo(x + k, y + k, x, y + r);
  cx.quadraticCurveTo(x - k, y + k, x - r, y);
  cx.quadraticCurveTo(x - k, y - k, x, y - r);
  cx.closePath();
}

function traceDroplet(cx: FaceCanvas, x: number, y: number, s: number): void {
  cx.beginPath();
  cx.moveTo(x, y - s);
  cx.bezierCurveTo(x + s * 0.85, y - s * 0.05, x + s * 0.62, y + s * 0.78, x, y + s * 0.78);
  cx.bezierCurveTo(x - s * 0.62, y + s * 0.78, x - s * 0.85, y - s * 0.05, x, y - s);
  cx.closePath();
}

/* ---------------------------------------------------------------- 符号 */

interface GlyphEnvironment {
  color: string;
  blush: string;
  eyes: EyeMetrics[];
}

function drawGlyph(
  cx: FaceCanvas,
  spec: GlyphSpec,
  eyes: EyeMetrics[],
  alpha: number,
  palette: TintPalette,
  resolveToken: TokenResolver,
): void {
  const fn = GLYPHS[spec.k];
  if (!fn) return;
  const env: GlyphEnvironment = {
    color: palette.core,
    blush: resolveToken("face-rose-blush"),
    eyes,
  };
  cx.save();
  cx.lineCap = "round";
  cx.lineJoin = "round";
  cx.globalAlpha = alpha;
  if (EYE_RELATIVE_GLYPHS.has(spec.k)) {
    fn(cx, env);
  } else {
    const slot = SLOTS[spec.slot ?? "ur"];
    const rad = (slot.deg * Math.PI) / 180;
    const s = PROP_SCALE[spec.k] ?? GLYPH_SCALE.outer;
    cx.translate(HEAD.centerX + Math.cos(rad) * slot.r, HEAD.centerY + Math.sin(rad) * slot.r);
    cx.scale(s, s);
    fn(cx, env);
  }
  cx.restore();
}

const GLYPHS: Partial<Record<FaceGlyphKind, (cx: FaceCanvas, env: GlyphEnvironment) => void>> = {
  spark_exclaim(cx, env) {
    cx.strokeStyle = env.color;
    cx.lineWidth = 4.5;
    for (const deg of [-150, -90, -30]) {
      const r = (deg * Math.PI) / 180;
      cx.beginPath();
      cx.moveTo(Math.cos(r) * 10, Math.sin(r) * 10);
      cx.lineTo(Math.cos(r) * 19, Math.sin(r) * 19);
      cx.stroke();
    }
  },
  star_sparkle(cx, env) {
    cx.fillStyle = env.color;
    traceFourStar(cx, -3, 3, 15);
    cx.fill();
    traceFourStar(cx, 13, -12, 6.5);
    cx.fill();
  },
  forehead_star(cx, env) {
    cx.fillStyle = env.color;
    cx.globalAlpha *= 0.9;
    traceFourStar(cx, HEAD.centerX, HEAD.centerY - HEAD.glassRadius * 0.62, 11);
    cx.fill();
  },
  question(cx, env) {
    cx.strokeStyle = env.color;
    cx.lineWidth = 4.5;
    cx.beginPath();
    cx.arc(0, -7, 8, Math.PI * 1.05, Math.PI * 0.35);
    cx.lineTo(0, 4);
    cx.stroke();
    cx.fillStyle = env.color;
    traceCircle(cx, 0, 13, 3);
    cx.fill();
  },
  blush(cx, env) {
    cx.fillStyle = env.blush;
    const k = 1.3;
    for (const eye of env.eyes) {
      const dir = eye.x < HEAD.centerX ? -1 : 1;
      cx.beginPath();
      cx.ellipse(eye.x + dir * eye.a * 1.15, eye.y + eye.b * 0.95, eye.a * 0.8 * k, eye.a * 0.36 * k, 0, 0, Math.PI * 2);
      cx.fill();
    }
  },
  heart_float(cx, env) {
    cx.fillStyle = env.color;
    traceHeart(cx, 0, 0, 14);
    cx.fill();
    cx.globalAlpha *= 0.7;
    traceHeart(cx, -15, -14, 7);
    cx.fill();
  },
  teardrop(cx, env) {
    cx.fillStyle = env.color;
    const k = 1.3;
    for (const eye of env.eyes) {
      const dir = eye.x < HEAD.centerX ? -1 : 1;
      traceDroplet(cx, eye.x + dir * eye.a * 0.78, eye.y + eye.b * 0.82, 8.5 * k);
      cx.fill();
    }
  },
  corner_tear(cx, env) {
    cx.fillStyle = env.color;
    const k = 1.3;
    for (const eye of env.eyes) {
      const dir = eye.x < HEAD.centerX ? -1 : 1;
      traceDroplet(cx, eye.x + dir * eye.a * 1.1, eye.y - eye.b * 0.3, 6.5 * k);
      cx.fill();
    }
  },
  gloom_lines(cx, env) {
    cx.strokeStyle = env.color;
    cx.lineWidth = 3.6;
    cx.globalAlpha *= 0.75;
    for (let i = 0; i < 4; i++) {
      const x = -13 + i * 8.6;
      const len = 16 - (i % 2) * 5;
      cx.beginPath();
      cx.moveTo(x, -len / 2);
      cx.lineTo(x, len / 2);
      cx.stroke();
    }
  },
  sweat_drop(cx, env) {
    cx.fillStyle = env.color;
    const eye = env.eyes[0];
    traceDroplet(cx, eye.x - eye.a * 1.3, eye.y - eye.b * 0.7, 9 * 1.3);
    cx.fill();
  },
  sigh_puff(cx, env) {
    cx.strokeStyle = env.color;
    cx.lineWidth = 3.6;
    cx.globalAlpha *= 0.8;
    traceCircle(cx, -6, 2, 8);
    cx.stroke();
    traceCircle(cx, 5, -2, 6.5);
    cx.stroke();
    traceCircle(cx, 13, 5, 3.5);
    cx.stroke();
  },
  zzz(cx, env) {
    cx.strokeStyle = env.color;
    cx.lineWidth = 3.4;
    const drawZ = (x: number, y: number, s: number) => {
      cx.beginPath();
      cx.moveTo(x - s, y - s);
      cx.lineTo(x + s, y - s);
      cx.lineTo(x - s, y + s);
      cx.lineTo(x + s, y + s);
      cx.stroke();
    };
    drawZ(-14, 9, 5.5);
    drawZ(-3, -1, 7.5);
    drawZ(8, -11, 9);
  },
  coffee_cup(cx, env) {
    cx.strokeStyle = env.color;
    cx.lineWidth = 3.6;
    cx.beginPath();
    cx.moveTo(-13, -3);
    cx.lineTo(-11, 12);
    cx.lineTo(9, 12);
    cx.lineTo(11, -3);
    cx.closePath();
    cx.stroke();
    cx.beginPath();
    cx.arc(12, 3, 4, -Math.PI * 0.5, Math.PI * 0.5);
    cx.stroke();
    cx.globalAlpha *= 0.7;
    for (const x of [-5, 3]) {
      cx.beginPath();
      cx.moveTo(x, -7);
      cx.quadraticCurveTo(x + 3, -10, x, -13);
      cx.quadraticCurveTo(x - 3, -16, x, -19);
      cx.stroke();
    }
  },
  chew_cheeks(cx, env) {
    // 两道短弧贴在眼睛外下方：脸颊鼓起的示意，不是嘴。
    cx.strokeStyle = env.color;
    cx.lineWidth = 3.6;
    cx.globalAlpha *= 0.75;
    for (const eye of env.eyes) {
      const dir = eye.x < HEAD.centerX ? -1 : 1;
      cx.beginPath();
      cx.arc(
        eye.x + dir * eye.a * 1.4,
        eye.y + eye.b * 0.55,
        12,
        dir > 0 ? -0.9 : Math.PI - 0.9,
        dir > 0 ? 0.9 : Math.PI + 0.9,
      );
      cx.stroke();
    }
  },
  straw_cup(cx, env) {
    cx.strokeStyle = env.color;
    cx.lineWidth = 3.6;
    cx.beginPath();
    cx.moveTo(-11, -4);
    cx.lineTo(-8, 14);
    cx.lineTo(8, 14);
    cx.lineTo(11, -4);
    cx.closePath();
    cx.stroke();
    cx.beginPath();
    cx.moveTo(3, -4);
    cx.lineTo(10, -19);
    cx.lineTo(17, -19);
    cx.stroke();
  },
  music_notes(cx, env) {
    cx.fillStyle = env.color;
    cx.strokeStyle = env.color;
    cx.lineWidth = 3.4;
    for (const [x, y] of [
      [-9, 8],
      [9, 2],
    ] as const) {
      cx.beginPath();
      cx.ellipse(x, y, 5.4, 4.2, -0.35, 0, Math.PI * 2);
      cx.fill();
      cx.beginPath();
      cx.moveTo(x + 4.8, y - 1);
      cx.lineTo(x + 4.8, y - 18);
      cx.stroke();
    }
    cx.beginPath();
    cx.moveTo(-4.2, -10);
    cx.lineTo(13.8, -16);
    cx.lineWidth = 5;
    cx.stroke();
  },
  glasses(cx, env) {
    // 镜框跟随眼型：与眼睛同比例的超椭圆外扩一圈。
    cx.strokeStyle = env.color;
    cx.lineWidth = 3.2;
    cx.globalAlpha *= 0.9;
    const [l, r] = env.eyes;
    for (const eye of env.eyes) {
      traceSuperellipse(cx, eye.x, eye.y, eye.a * 1.32, eye.b * 1.2, EYE.exponent);
      cx.stroke();
    }
    cx.beginPath();
    cx.moveTo(l.x + l.a * 1.32, l.y);
    cx.quadraticCurveTo((l.x + r.x) / 2, (l.y + r.y) / 2 - 6, r.x - r.a * 1.32, r.y);
    cx.stroke();
  },
  scan_trails(cx, env) {
    // 拖尾画在视线反方向：眼睛往哪边看，拖尾就留在另一边。
    cx.strokeStyle = env.color;
    cx.lineWidth = 3;
    cx.globalAlpha *= 0.6;
    for (const eye of env.eyes) {
      const dir = eye.x >= eye.ax ? 1 : -1;
      for (let i = 0; i < 3; i++) {
        const y = eye.y - eye.b * 0.5 + i * eye.b * 0.5;
        cx.beginPath();
        cx.moveTo(eye.x - dir * eye.a * 1.2, y);
        cx.lineTo(eye.x - dir * (eye.a * 1.2 + 12 + i * 4), y);
        cx.stroke();
      }
    }
  },
  under_arc(cx, env) {
    // 眼下两道很短的微光：眼眶湿润的示意，贴着下眼睑，不做成眼袋。
    cx.strokeStyle = env.color;
    cx.lineWidth = 3;
    cx.globalAlpha *= 0.7;
    for (const eye of env.eyes) {
      cx.beginPath();
      cx.arc(eye.x, eye.y + eye.b * 0.45, eye.b * 0.7, Math.PI * 0.35, Math.PI * 0.65);
      cx.stroke();
    }
  },
  timer_clock(cx, env) {
    cx.strokeStyle = env.color;
    cx.lineWidth = 3.6;
    traceCircle(cx, 0, 2, 13);
    cx.stroke();
    cx.beginPath();
    cx.moveTo(0, 2);
    cx.lineTo(0, -6);
    cx.moveTo(0, 2);
    cx.lineTo(6, 5);
    cx.stroke();
    cx.beginPath();
    cx.moveTo(-4, -15);
    cx.lineTo(4, -15);
    cx.stroke();
  },
  confetti(cx, env) {
    cx.fillStyle = env.color;
    const pts: Array<[number, number, number]> = [
      [-14, -8, 0.5],
      [-2, -16, 1.2],
      [12, -10, 2.1],
      [-8, 6, 2.6],
      [8, 4, 0.2],
      [14, -17, 1.5],
    ];
    for (const [x, y, rot] of pts) {
      cx.save();
      cx.translate(x, y);
      cx.rotate(rot);
      cx.fillRect(-4, -1.8, 8, 3.6);
      cx.restore();
    }
  },
  terminal_prompt(cx, env) {
    cx.strokeStyle = env.color;
    cx.lineWidth = 3.2;
    cx.beginPath();
    cx.roundRect(-16, -12, 32, 24, 5);
    cx.stroke();
    cx.beginPath();
    cx.moveTo(-9, -4);
    cx.lineTo(-3, 1);
    cx.lineTo(-9, 6);
    cx.stroke();
    cx.beginPath();
    cx.moveTo(1, 6);
    cx.lineTo(9, 6);
    cx.stroke();
  },
  magnifier(cx, env) {
    cx.strokeStyle = env.color;
    cx.lineWidth = 3.8;
    traceCircle(cx, -4, -4, 10);
    cx.stroke();
    cx.beginPath();
    cx.moveTo(4, 4);
    cx.lineTo(14, 14);
    cx.stroke();
  },
  checkmark(cx, env) {
    cx.strokeStyle = env.color;
    cx.lineWidth = 5;
    cx.beginPath();
    cx.moveTo(-13, 1);
    cx.lineTo(-4, 10);
    cx.lineTo(13, -9);
    cx.stroke();
  },
  warning_bang(cx, env) {
    cx.strokeStyle = env.color;
    cx.lineWidth = 5;
    cx.beginPath();
    cx.moveTo(0, -13);
    cx.lineTo(0, 3);
    cx.stroke();
    cx.fillStyle = env.color;
    traceCircle(cx, 0, 12, 3.2);
    cx.fill();
  },
  memory_dots(cx, env) {
    cx.fillStyle = env.color;
    for (const [x, y, r] of [
      [-14, 8, 3],
      [-3, 1, 4.4],
      [10, -8, 6],
    ] as const) {
      traceCircle(cx, x, y, r);
      cx.fill();
    }
  },
  hourglass(cx, env) {
    cx.strokeStyle = env.color;
    cx.lineWidth = 3.4;
    cx.beginPath();
    cx.moveTo(-10, -14);
    cx.lineTo(10, -14);
    cx.moveTo(-10, 14);
    cx.lineTo(10, 14);
    cx.stroke();
    cx.beginPath();
    cx.moveTo(-9, -14);
    cx.lineTo(9, -14);
    cx.lineTo(0, 0);
    cx.lineTo(9, 14);
    cx.lineTo(-9, 14);
    cx.lineTo(0, 0);
    cx.closePath();
    cx.stroke();
  },
  offline_wave(cx, env) {
    cx.strokeStyle = env.color;
    cx.lineWidth = 3.4;
    for (const r of [6, 12, 18]) {
      cx.beginPath();
      cx.arc(0, 6, r, Math.PI * 1.25, Math.PI * 1.75);
      cx.stroke();
    }
    cx.fillStyle = env.color;
    traceCircle(cx, 0, 6, 2.8);
    cx.fill();
    cx.beginPath();
    cx.moveTo(-13, -13);
    cx.lineTo(13, 13);
    cx.stroke();
  },
  wifi_arcs(cx, env) {
    cx.strokeStyle = env.color;
    cx.lineWidth = 3.6;
    for (const r of [6, 12, 18]) {
      cx.beginPath();
      cx.arc(0, 8, r, Math.PI * 1.25, Math.PI * 1.75);
      cx.stroke();
    }
    cx.fillStyle = env.color;
    traceCircle(cx, 0, 8, 2.8);
    cx.fill();
  },
  sun_rays(cx, env) {
    cx.strokeStyle = env.color;
    cx.lineWidth = 3.6;
    traceCircle(cx, 0, 0, 7);
    cx.stroke();
    for (let i = 0; i < 8; i++) {
      const r = (i * Math.PI) / 4;
      cx.beginPath();
      cx.moveTo(Math.cos(r) * 11, Math.sin(r) * 11);
      cx.lineTo(Math.cos(r) * 17, Math.sin(r) * 17);
      cx.stroke();
    }
  },
  raindrops(cx, env) {
    cx.strokeStyle = env.color;
    cx.lineWidth = 3.4;
    for (const [x, y, len] of [
      [-10, -8, 12],
      [2, -2, 14],
      [13, -10, 11],
    ] as const) {
      cx.beginPath();
      cx.moveTo(x + 3, y);
      cx.lineTo(x - 3, y + len);
      cx.stroke();
    }
  },
};
