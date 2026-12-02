/**
 * 表盘几何（v2.0 · 参考图版）
 *
 * 270° 整圆扫角：0% 在左下（SVG 135°），顺时针经顶部（50%，270°）
 * 到右下（100%，405°）。底部 90° 空缺留给中心大读数，指针永不扫过。
 *
 * 同心层（由外向内），取自参考图实测比例：
 *   镀铬环 120 → 进度带 110（带宽 9）→ 刻度环 101..92 → 数字 70 → 指针 84 → 轴毂 8
 *
 * 坐标系：viewBox 0 0 260 260，圆心 (130, 130)。
 * SVG 中 y 轴向下，故角度增大 = 视觉顺时针。
 */

export const GAUGE_START_ANGLE = 135;
export const GAUGE_SWEEP = 270;

/** 同心层半径（由外向内） */
export const RADIUS = {
  /** 镀铬外环 */
  bezel: 120,
  /** 表盘面 */
  face: 117,
  /** 进度带中心半径 */
  quota: 110,
  /** 进度带径向厚度 */
  quotaBand: 9,
  /** 刻度环 */
  tickOuter: 101,
  tickMajorInner: 92,
  tickMinorInner: 97,
  /** 刻度数字 */
  numeral: 70,
  /** 指针尖端 */
  needle: 84,
  /** 轴毂 */
  hub: 8,
} as const;

/** 低额度警戒区：剩余比例 ≤ 20% */
export const DANGER_ZONE = 0.2;

/** 进度带分段：每 5% 一道分隔缝 */
export const ARC_SEGMENTS = Array.from({ length: 19 }, (_, index) => (index + 1) / 20);

export function clamp(value: number, min = 0, max = 1): number {
  return Math.min(max, Math.max(min, value));
}

export function angleForRatio(ratio: number): number {
  return GAUGE_START_ANGLE + GAUGE_SWEEP * clamp(ratio);
}

export function polarPoint(radius: number, angle: number, center = 130) {
  const radians = (angle * Math.PI) / 180;
  return {
    x: center + radius * Math.cos(radians),
    y: center + radius * Math.sin(radians),
  };
}

export function describeArc(radius: number, startRatio: number, endRatio: number): string {
  // 零长度弧（例如 0% 额度）直接不画，避免 M...A...同一点的退化路径
  if (Math.abs(endRatio - startRatio) < 1e-9) return '';
  const startAngle = angleForRatio(startRatio);
  const endAngle = angleForRatio(endRatio);
  const start = polarPoint(radius, startAngle);
  const end = polarPoint(radius, endAngle);
  const largeArcFlag = endAngle - startAngle > 180 ? 1 : 0;
  return [
    `M ${start.x.toFixed(4)} ${start.y.toFixed(4)}`,
    `A ${radius} ${radius} 0 ${largeArcFlag} 1 ${end.x.toFixed(4)} ${end.y.toFixed(4)}`,
  ].join(' ');
}

/** 主刻度：11 条（p = 0 … 1.0，步进 0.1） */
export const MAJOR_TICKS = Array.from({ length: 11 }, (_, index) => index / 10);

/** 次刻度：p = 0.02 步进并排除主刻度位，共 40 条 */
export const MINOR_TICKS = Array.from({ length: 49 }, (_, index) => (index + 1) / 50)
  .filter((ratio) => !MAJOR_TICKS.some((major) => Math.abs(major - ratio) < 0.0001));
