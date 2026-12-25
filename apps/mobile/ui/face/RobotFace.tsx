import { Canvas, Picture, Skia } from "@shopify/react-native-skia";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Animated, Easing, StyleSheet } from "react-native";
import {
  drawRobotFaceTransition,
  drawStageAmbientBackdrop,
  easeOutCubic,
  hasAmbientMotion,
  lerp,
  normalizeBlinkProgress,
  type FaceInsets,
  type FaceVisualState,
  type TokenResolver,
} from "./face-drawing";
import { resolveFaceExpressionRecipe } from "./face-recipes";
import { STAGE_BASE_PILL_HEIGHT, STAGE_BASE_PILL_WIDTH, type StageFaceGeometry } from "../stage/posture-geometry";
import { drawWindowBackdrop } from "../stage/window-light";
import { SkiaFaceCanvas } from "./SkiaFaceCanvas";
import { BREATH, POSTURE } from "../motion";

interface Geometry {
  width: number;
  height: number;
  insets: FaceInsets;
  resolveToken: TokenResolver;
}

const shift = { dx: 0, dy: 0 };

export const StageBackdrop = memo(function StageBackdrop({ width, height, insets, resolveToken, surfaceY }: Geometry & { surfaceY: number | null }) {
  const picture = (() => {
    const size = { width, height };
    const recorder = Skia.PictureRecorder();
    const canvas = recorder.beginRecording(Skia.XYWHRect(0, 0, width, height));
    const face = new SkiaFaceCanvas(canvas);
    // 主页走「窗 · 光」的三段底色 + 侧光 + 台面线；插件接管舞台时保留原环境层，
    // 因为那些插件的画布是按「正中对称的脸 + 底部柔光」排的。
    if (surfaceY === null) drawStageAmbientBackdrop(face, size, resolveToken, insets);
    else drawWindowBackdrop(face, size, resolveToken, surfaceY);
    return recorder.finishRecordingAsPicture();
  })();
  return (
    <Canvas style={StyleSheet.absoluteFill} pointerEvents="none" accessible={false}>
      <Picture picture={picture} />
    </Canvas>
  );
});

interface FaceFrame {
  from: FaceVisualState;
  to: FaceVisualState;
  progress: number;
  /** 姿态（tilt / nod / turn）单独的弹簧进度，可能超过 1（轻微回弹）。 */
  poseProgress: number;
  timeSec: number;
}

/** 姿态用解析欠阻尼弹簧，ζ 0.7、ω 18 rad/s；约 300ms 收敛并带一次轻微回弹。 */
const POSE_SPRING = { zeta: 0.7, omega: 18 } as const;
const POSE_SETTLE_MS = 340;

function poseSpringResponse(elapsedMs: number): number {
  const t = elapsedMs / 1000;
  const { zeta, omega } = POSE_SPRING;
  const damped = omega * Math.sqrt(1 - zeta * zeta);
  const decay = Math.exp(-zeta * omega * t);
  return 1 - decay * (Math.cos(damped * t) + (zeta * omega / damped) * Math.sin(damped * t));
}

function settled(state: FaceVisualState): FaceFrame {
  return { from: state, to: state, progress: 1, poseProgress: 1, timeSec: 0 };
}

/** 自己驱动视线的表情不叠加微视线。 */
const SELF_DRIVEN_GAZE: ReadonlySet<string> = new Set([
  "thinking",
  "reading_scan",
  "searching_radar",
  "memory_recall",
  "offline_lost",
]);

/**
 * 微视线：每 2–5s 在 ±0.35 内换一次目标；过渡由帧插值的 190ms 视线时长承担。
 * `enabled` 为 false（减少动效、表达式自驱视线、运行时已有明确视线）时回到正中。
 */
function useIdleGaze(enabled: boolean): { x: number; y: number } {
  const [drift, setDrift] = useState({ x: 0, y: 0 });
  useEffect(() => {
    if (!enabled) {
      setDrift({ x: 0, y: 0 });
      return;
    }
    let timer: ReturnType<typeof setTimeout>;
    let active = true;
    const schedule = () => {
      timer = setTimeout(() => {
        if (!active) return;
        setDrift({ x: (Math.random() * 2 - 1) * 0.35, y: (Math.random() * 2 - 1) * 0.35 });
        schedule();
      }, 2_000 + Math.random() * 3_000);
    };
    schedule();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [enabled]);
  return drift;
}

function visualState(frame: FaceFrame): FaceVisualState {
  const { from, to, progress } = frame;
  if (progress >= 0.999) return to;
  return {
    expression: progress < 0.45 ? from.expression : to.expression,
    gaze: { x: lerp(from.gaze.x, to.gaze.x, progress), y: lerp(from.gaze.y, to.gaze.y, progress) },
    blinkProgress: lerp(normalizeBlinkProgress(from), normalizeBlinkProgress(to), progress),
  };
}

function useFaceFrame(state: FaceVisualState, motion: boolean, dynamicRecipe?: Record<string, unknown>): FaceFrame {
  const { expression, blinkProgress, gaze: { x, y } } = state;
  const latest = useRef(settled(state));
  const [frame, setFrame] = useState(() => settled(state));
  const [epoch] = useState(() => performance.now());
  const ticker = useRef<{ timer?: ReturnType<typeof setTimeout>; frame?: number }>({});

  function stopTicker() {
    if (ticker.current.frame !== undefined) cancelAnimationFrame(ticker.current.frame);
    if (ticker.current.timer !== undefined) clearTimeout(ticker.current.timer);
    ticker.current = {};
  }
  useEffect(() => stopTicker, []);

  useEffect(() => {
    const next = { expression, blinkProgress, gaze: { x, y } };
    const publish = (next: FaceFrame) => {
      latest.current = next;
      setFrame(next);
    };
    if (!motion) {
      stopTicker();
      publish(settled(next));
      return;
    }

    const target = latest.current.to;
    const gazeDelta = Math.abs(target.gaze.x - x) + Math.abs(target.gaze.y - y);
    const blinkDelta = Math.abs(normalizeBlinkProgress(target) - normalizeBlinkProgress(next));
    const changed = target.expression !== expression || gazeDelta >= 0.002 || blinkDelta >= 0.002;
    const ambient = hasAmbientMotion(expression);
    if (!changed && (ticker.current.frame !== undefined || ticker.current.timer !== undefined || !ambient)) return;

    const from = visualState(latest.current);
    const expressionChanged = target.expression !== expression;
    const duration = !changed ? 0 : expressionChanged ? 260 : gazeDelta >= 0.01 ? 190 : 95;
    const started = performance.now();

    stopTicker();
    const tick = () => {
      ticker.current = {};
      const now = performance.now();
      const elapsed = now - started;
      const progress = duration > 0 ? Math.min(elapsed / duration, 1) : 1;
      const poseProgress = expressionChanged && duration > 0
        ? (elapsed >= POSE_SETTLE_MS ? 1 : poseSpringResponse(elapsed))
        : progress;
      const timeSec = ambient || progress < 1 ? (now - epoch) / 1000 : 0;
      publish({ from, to: next, progress: easeOutCubic(progress), poseProgress, timeSec });
      const poseRunning = expressionChanged && duration > 0 && elapsed < POSE_SETTLE_MS;
      if (progress < 1 || poseRunning) ticker.current.frame = requestAnimationFrame(tick);
      else if (ambient) ticker.current.timer = setTimeout(tick, 28);
    };
    tick();
  }, [expression, blinkProgress, x, y, motion, epoch, dynamicRecipe]);

  return frame;
}

function clampUnit(value: number): number {
  return Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0;
}

// dynamicRecipe 只通过模块级 registry 影响绘制，不在 picture 回调里直接读取；编译器会因此
// 丢弃该依赖并复用旧画面，所以这里显式退出编译，保留手动缓存。
export const RobotFace = memo(function RobotFace({
  width, height, insets, resolveToken, state, motion, label, dynamicRecipe,
}: Geometry & { state: FaceVisualState; motion: boolean; label: string; dynamicRecipe?: Record<string, unknown> }) {
  "use no memo";
  const gazeAtRest = Math.abs(state.gaze.x) < 0.02 && Math.abs(state.gaze.y) < 0.02;
  const drift = useIdleGaze(motion && !SELF_DRIVEN_GAZE.has(state.expression) && gazeAtRest);
  const visualStateWithDrift = useMemo<FaceVisualState>(() => ({
    expression: state.expression,
    blinkProgress: state.blinkProgress,
    gaze: {
      x: clampUnit(state.gaze.x + drift.x),
      y: clampUnit(state.gaze.y + drift.y),
    },
  }), [state.expression, state.blinkProgress, state.gaze.x, state.gaze.y, drift.x, drift.y]);
  const frame = useFaceFrame(visualStateWithDrift, motion, dynamicRecipe);
  const [breath] = useState(() => new Animated.Value(1));
  const breathing = motion && resolveFaceExpressionRecipe(state.expression).breath !== false;

  useEffect(() => {
    if (!breathing) {
      breath.setValue(1);
      return;
    }
    breath.setValue(BREATH.minScale);
    const timing = (toValue: number) => Animated.timing(breath, {
      toValue, duration: BREATH.durationMs, easing: Easing.inOut(Easing.ease), useNativeDriver: true,
      isInteraction: false,
    });
    const loop = Animated.loop(Animated.sequence([timing(1), timing(BREATH.minScale)]));
    loop.start();
    return () => loop.stop();
  }, [breath, breathing]);

  const picture = useMemo(() => {
    const recorder = Skia.PictureRecorder();
    const canvas = recorder.beginRecording(Skia.XYWHRect(0, 0, width, height));
    drawRobotFaceTransition(new SkiaFaceCanvas(canvas), { width, height }, frame.from,
      frame.to, frame.progress, frame.poseProgress, shift, resolveToken, insets, frame.timeSec, true);
    return recorder.finishRecordingAsPicture();
  }, [width, height, frame, resolveToken, insets, dynamicRecipe]);

  return (
    <Animated.View style={[StyleSheet.absoluteFill, { opacity: breath }]} pointerEvents="none">
      <Canvas style={StyleSheet.absoluteFill} testID="lulu-face" accessible accessibilityRole="image" accessibilityLabel={label}>
        <Picture picture={picture} />
      </Canvas>
    </Animated.View>
  );
});

export function StageFace({ geometry, ...face }: Parameters<typeof RobotFace>[0] & { geometry: StageFaceGeometry }) {
  const { width, height, motion, resolveToken } = face;
  const [values] = useState(() => ({
    x: new Animated.Value(geometry.translateX), y: new Animated.Value(geometry.translateY), scale: new Animated.Value(geometry.scale),
    pillX: new Animated.Value(geometry.pillTranslateX), pillY: new Animated.Value(geometry.pillTranslateY),
    pillScale: new Animated.Value(geometry.pillScale), opacity: new Animated.Value(geometry.pillOpacity),
  }));
  const { translateX, translateY, scale, pillTranslateX, pillTranslateY, pillScale, pillOpacity } = geometry;
  useEffect(() => {
    const targets: Array<[Animated.Value, number]> = [[values.x, translateX], [values.y, translateY], [values.scale, scale],
      [values.pillX, pillTranslateX], [values.pillY, pillTranslateY], [values.pillScale, pillScale], [values.opacity, pillOpacity]];
    if (!motion) {
      targets.forEach(([value, target]) => value.setValue(target));
      return;
    }
    const animation = Animated.parallel(targets.map(([value, target]) => Animated.timing(value, {
      toValue: target, duration: POSTURE.durationMs, easing: Easing.out(Easing.cubic), useNativeDriver: true,
    })));
    animation.start();
    return () => animation.stop();
  }, [motion, translateX, translateY, scale, pillTranslateX, pillTranslateY, pillScale, pillOpacity, values]);

  return <>
    <Animated.View pointerEvents="none" style={{ position: "absolute", width: STAGE_BASE_PILL_WIDTH, height: STAGE_BASE_PILL_HEIGHT,
      zIndex: 14,
      left: (width - STAGE_BASE_PILL_WIDTH) / 2, top: (height - STAGE_BASE_PILL_HEIGHT) / 2, borderRadius: STAGE_BASE_PILL_HEIGHT / 2,
      backgroundColor: resolveToken("stage-pill-bg"), borderColor: resolveToken("stage-pill-border"), borderWidth: 1, opacity: values.opacity,
      transform: [{ translateX: values.pillX }, { translateY: values.pillY }, { scale: values.pillScale }],
    }} />
    <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill,
      { zIndex: 15, transform: [{ translateX: values.x }, { translateY: values.y }, { scale: values.scale }] }]}>
      <RobotFace {...face} />
    </Animated.View>
  </>;
}
