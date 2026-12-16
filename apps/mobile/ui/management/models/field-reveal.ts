const LABEL_OFFSET = 24;
const MARGIN = 16;

export interface FieldRevealInput {
  /** 输入框顶部相对滚动内容的坐标。 */
  top: number;
  height: number;
  /** 当前滚动偏移。 */
  visibleTop: number;
  /** 滚动区可视高度。 */
  viewport: number;
}

/**
 * 计算让输入框滚入可视区所需的偏移；已完整可见时返回 undefined。
 * 视口足够时连同上方标签一起显示，视口不足时优先保证输入框本身可见。
 */
export function fieldRevealOffset({ top, height, visibleTop, viewport }: FieldRevealInput): number | undefined {
  if (viewport <= 0) return undefined;
  const includeLabel = viewport >= LABEL_OFFSET + height;
  const blockTop = includeLabel ? top - LABEL_OFFSET : top;
  const blockBottom = top + height;
  const blockHeight = blockBottom - blockTop;
  if (blockHeight > viewport) return blockTop === visibleTop ? undefined : Math.max(0, blockTop);
  const margin = Math.min(MARGIN, Math.floor((viewport - blockHeight) / 2));
  const visibleBottom = visibleTop + viewport;
  if (blockTop < visibleTop + margin) return Math.max(0, blockTop - margin);
  if (blockBottom > visibleBottom - margin) return blockBottom - viewport + margin;
  return undefined;
}
