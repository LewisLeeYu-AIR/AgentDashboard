/**
 * 横向滚动带的布局计算（纯函数，供组件与单测共用）。
 *
 * 公式来自 docs/07-仪表横向滚动交互方案.md §4.1：
 * 一条 flex 行 = N 张真实卡 + K 张副本卡，卡间 gap 固定。
 * 每次平移「一整组 N 张卡」的距离（含尾部 gap），因此接缝恰好保持一个 gap，
 * 循环无缝。速度固定 ~40px/s，匀速。
 */

/** 匀速线速度（px/s），方案 §0/§B 固定值，不做设置项 */
export const TICKER_SPEED_PX_PER_SEC = 40;

export interface TickerLayout {
  /** 一「单元」= 卡宽 + 一个 gap（一张卡在轨道上占据的步进距离） */
  unit: number;
  /** 一个完整循环平移的距离 = 一整组 N 张卡（含尾部 gap） */
  shift: number;
  /** 匀速走完 shift 所需秒数 */
  durationSeconds: number;
  /** 需要复制的副本卡数量（循环取模真实卡） */
  copies: number;
}

/**
 * @param viewportWidth 可视区宽度（viewport.clientWidth）
 * @param cardWidth     单张卡宽度（首卡 offsetWidth）
 * @param gap           卡间距（computed column-gap）
 * @param cardCount     真实卡数量 N
 */
export function computeTickerLayout(
  viewportWidth: number,
  cardWidth: number,
  gap: number,
  cardCount: number,
): TickerLayout {
  // 非法输入时退化为「不滚、无副本」的安全值，避免出现 0 周期或负 duration
  if (!Number.isFinite(viewportWidth) || !Number.isFinite(cardWidth)
    || !Number.isFinite(gap) || !Number.isFinite(cardCount)
    || cardWidth <= 0 || cardCount <= 0) {
    return { unit: 0, shift: 0, durationSeconds: 0, copies: 0 };
  }

  const unit = cardWidth + Math.max(0, gap);
  const shift = cardCount * unit;
  const durationSeconds = shift / TICKER_SPEED_PX_PER_SEC;
  // 副本份数 = 填满视口所需卡数 + 1（多一份保证接缝处不露空）
  const copies = Math.ceil(viewportWidth / unit) + 1;

  return { unit, shift, durationSeconds, copies };
}
