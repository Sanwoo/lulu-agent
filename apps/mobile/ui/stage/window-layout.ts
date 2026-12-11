/**
 * 方向 B「窗 · 光」的首页几何。
 *
 * 布局里最难维护的不是颜色，是「头占多宽、信息区从哪个 x 开始、台面线在哪」。
 * 这三个数值在绘制层（Skia canvas）和布局层（React Native）都要用，如果两边各写
 * 一份，改一次就会错一次。所以它们统一在这里声明，两边都从这里换算。
 *
 * 横向比例是在真机逻辑尺寸 874 × 402 上量出来的；纵向不再写死比例，
 * 由 `posture-geometry.ts` 根据真实的安全区和底部输入槽计算，避免不同底部 inset 下
 * 头压到台面线或输入槽。
 */

/** 圆头中心相对屏宽的位置。偏左，给右半屏腾出信息区。 */
export const FACE_CENTER_X_RATIO = 222 / 874;

/** 右半屏信息区从屏宽的哪里开始。 */
export const INFO_START_X_RATIO = 452 / 874;

/** 首页左右内边距。 */
export const CONTENT_INSET = 24;

/** 底部输入槽高度。 */
export const DOCK_HEIGHT = 76;

/** 圆头与顶部安全区之间的呼吸留白。 */
export const HOME_FACE_TOP_PADDING = 24;

/** 圆头底缘与底部输入槽上沿之间保留的细缝。 */
export const HOME_FACE_DOCK_GAP = 2;
