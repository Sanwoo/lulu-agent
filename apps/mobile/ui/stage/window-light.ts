/**
 * 「窗 · 光」的舞台环境层。
 *
 * 方向 B 把主页定义成一台**常驻设备**：它侧身坐在台面左边，右半屏是此刻的信息。
 * 让这个定义成立的不是装饰，而是三样结构性元素，按绘制顺序：
 *
 * 1. **三段底色**：顶部略亮、中部中调、底部最沉。OLED 上仍是深底，不换风格。
 * 2. **侧光带**：从左上斜切到右下的极淡暖光，说明「窗在这一侧」。
 *    峰值 alpha 0.075，对底色的影响不到 2 个灰阶，读起来是环境光而不是光源。
 * 3. **台面线**：横贯全宽的一条 hairline，y 由调用方按底部输入槽的真实占位传入。
 *    它给眼睛一个「站在什么上面」的参照，是 B 唯一的落地手段。
 *
 * 这三样都由这里提供，`Posture` 与布局层只负责传入尺寸。
 */

import type { FaceCanvas, TokenResolver } from "../face/face-drawing";

/** 侧光带：起点在左上角外侧，终点在右下。坐标相对屏宽/屏高。 */
export const WINDOW_LIGHT = {
  from: { x: -0.04, y: -0.32 },
  to: { x: 1.16, y: 1.06 },
  /** 纵向压扁比。越小越像一条斜带，越大越像一个圆斑。 */
  flatten: 0.34,
} as const;

/**
 * 三段底色的渐变停靠点。
 *
 * 不是三块色板，而是同一条径向渐变上取三个锚点，所以两套主题只需要各自的
 * `stage-window-*` 令牌，不需要为每一段都维护一个颜色。
 */
export const WINDOW_SHADE = { top: 0, mid: 0.52, bottom: 1 } as const;

/**
 * 在给定画布上绘制方向 B 的环境层。
 *
 * 这里刻意不复用 `drawStageAmbientBackdrop`：那一整套（磨砂颗粒 + 底部地平线柔光）
 * 是冲着「正中对称的脸」去配的，地平滑光正好落在脸下方，会把台面线读成第二道
 * 光斑。B 的底面只需要三段色 + 一道侧光 + 一条结构线。
 */
export function drawWindowBackdrop(
  cx: FaceCanvas,
  size: { width: number; height: number },
  resolveToken: TokenResolver,
  surfaceY: number,
): void {
  const { width, height } = size;
  if (!(width > 0 && height > 0)) return;

  cx.save();
  paintVerticalShade(cx, width, height, resolveToken);
  paintWindowLight(cx, width, height, resolveToken);
  paintSurfaceLine(cx, width, surfaceY, resolveToken);
  cx.restore();
}

function paintVerticalShade(cx: FaceCanvas, width: number, height: number, resolveToken: TokenResolver): void {
  // 径向而非线性：中心落在台面线下方，让「越靠近台面越暗」自然成立。
  const shade = cx.createRadialGradient(width / 2, height * 0.94, 0, width / 2, height * 0.94, height * 1.5);
  shade.addColorStop(WINDOW_SHADE.top, resolveToken("stage-window-top"));
  shade.addColorStop(WINDOW_SHADE.mid, resolveToken("stage-window-mid"));
  shade.addColorStop(WINDOW_SHADE.bottom, resolveToken("stage-window-bottom"));
  cx.fillStyle = shade;
  cx.fillRect(0, 0, width, height);
}

function paintWindowLight(cx: FaceCanvas, width: number, height: number, resolveToken: TokenResolver): void {
  const from = { x: WINDOW_LIGHT.from.x * width, y: WINDOW_LIGHT.from.y * height };
  const to = { x: WINDOW_LIGHT.to.x * width, y: WINDOW_LIGHT.to.y * height };
  const radius = Math.hypot(to.x - from.x, to.y - from.y);
  if (!(radius > 0)) return;

  const core = resolveToken("stage-window-light");
  // 渐变建在局部原点：着色器坐标跟随当前变换，画到哪就落在哪。
  // 若在这里写 from.x / from.y，会和下面的 translate 叠加成两倍偏移。
  const light = cx.createRadialGradient(0, 0, 0, 0, 0, radius);
  light.addColorStop(0, core);
  light.addColorStop(0.42, core);
  light.addColorStop(0.75, withAlpha(core, 0.16));
  light.addColorStop(1, withAlpha(core, 0));

  cx.save();
  // 把圆形光斑纵向压扁并旋转，让它成为一条斜向的带，而不是一个圆。
  cx.translate(from.x, from.y);
  cx.rotate(Math.atan2(to.y - from.y, to.x - from.x));
  cx.scale(1, WINDOW_LIGHT.flatten);
  cx.fillStyle = light;
  cx.fillRect(-radius, -radius, radius * 2, radius * 2);
  cx.restore();
}

function paintSurfaceLine(cx: FaceCanvas, width: number, y: number, resolveToken: TokenResolver): void {
  cx.fillStyle = resolveToken("stage-window-hairline");
  cx.fillRect(0, Math.round(y), width, 1);
}

function withAlpha(color: string, factor: number): string {
  const match = /^rgba?\(([^)]+)\)$/i.exec(color.trim());
  if (!match) return color;
  const parts = match[1].split(",").map(part => Number.parseFloat(part));
  if (parts.length < 3 || parts.some(value => !Number.isFinite(value))) return color;
  const alpha = (parts.length >= 4 ? parts[3] : 1) * Math.max(0, Math.min(1, factor));
  return `rgba(${parts[0]},${parts[1]},${parts[2]},${alpha.toFixed(3)})`;
}
