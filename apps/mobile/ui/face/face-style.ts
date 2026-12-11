/**
 * 前台桌宠面部的几何与质感常量。
 *
 * 这些数值决定「LULU 长什么样」：圆形哑光金属环、深色玻璃面、竖向圆角眼、
 * 外侧符号槽位、背景颗粒与微动幅度。颜色不在这里，全部走 `ui/theme.json` 语义令牌。
 * 换风格时改这一个文件即可，不需要在绘制流程里逐个找散落的字面量。
 *
 * 当前风格：一颗会歪头的哑光小黑球（matte metal ring + dark glass face）。
 * 眼睛是压印在玻璃上的暖米色竖向圆角眼，没有嘴、眉毛、瞳孔或高光球；
 * 所有情绪由眼型、眼睑、视线、头部姿态与环光承担。
 */

/** 逻辑坐标系：620 × 340，与 `face-drawing.ts` 的绘制空间一致。 */
export const FACE_SPACE = { width: 620, height: 340 } as const;

/**
 * 圆形头部。外径 160 与既有 `posture-geometry` 换算一致；
 * 玻璃面半径 146，环宽 14（约外径的 9%）。
 */
export const HEAD = {
  centerX: 310,
  centerY: 170,
  bodyRadius: 160,
  glassRadius: 146,
} as const;

/** 头部姿态：转头时头部整体横移，眼睛额外产生视差。 */
export const POSE = { turnShift: 7, turnParallax: 15 } as const;

/** 外侧符号的硬裁切框：最窄横屏也不能进入右侧信息区。 */
export const GLYPH_CLIP = { minX: 160, maxX: 515 } as const;

/** 双目锚点：间距 132，落在玻璃面中部。 */
export const EYE = {
  anchors: [
    { x: 244, y: 172 },
    { x: 376, y: 172 },
  ],
  /** 竖向半轴：眼宽 60 × 眼高 92，高宽比 1.53。 */
  halfWidth: 30,
  halfHeight: 46,
  /**
   * 超椭圆指数。2 = 椭圆；越大越接近圆角矩形。
   * 2.9 保留竖向圆角的方向感，但没有任何直边，避免真机尺寸下读成瓷砖 / 图标。
   */
  exponent: 2.9,
  /** 哑光柔边：最外层相对内芯的收缩比例与叠层数。 */
  softness: 0.06,
  layers: 4,
  bodyCoverage: 0.985,
  /** 视线位移上限（逻辑像素），gaze 为 -1..1。 */
  gazeX: 22,
  gazeY: 14,
  /** 眼睛外缘与玻璃面之间保留的最小间隙（逻辑像素）。 */
  glassMargin: 6,
} as const;

/** 眨眼时的纵向压扁下限（0.06 ≈ 一条粗线）。 */
export const BLINK_FLOOR = 0.06;

/**
 * 头部外侧符号槽位（极坐标，屏幕坐标系，y 向下）。
 * 锚点 = 头部圆心 + (r, deg)。两个槽位都在右上象限：
 * - 半径 196，符号外缘离金属环至少 6px，不压在环上；
 * - 角度收在右上象限，保证右缘不超过 `GLYPH_CLIP.maxX`、顶缘不低于顶边；
 * - 左侧不设槽位：头部左侧已经贴近屏幕安全区。
 */
export const SLOTS = {
  /** 情绪符号：疑问、星光、Zzz、汗、提示等。 */
  ur: { r: 196, deg: -44 },
  /** 叙事道具，也放单独的右侧情绪符号与成对符号。 */
  r: { r: 196, deg: -26 },
} as const;

/** 符号倍数：外侧符号、道具、贴眼符号。 */
export const GLYPH_SCALE = { outer: 1.35, prop: 1.45, eye: 1.3 } as const;

/**
 * 背景颗粒：更细更密，像磨砂表面而不是均匀点阵。
 * 原值是 39 × 21 颗 1.4px 的点，颗粒感偏大且规整，容易被看成"科技点阵"。
 */
export const TEXTURE = { columns: 92, rows: 50, dot: 1, alpha: 0.42 } as const;

/** 底部地平线柔光：宽度相对屏宽，纵向压扁比，强度倍率。 */
export const HORIZON = { widthRatio: 0.39, flatten: 28, maxWidth: 220, strength: 0.55 } as const;
