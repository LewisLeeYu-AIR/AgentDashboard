import type { CreditThreshold } from '../../core/types';

const DAY_MS = 86_400_000;

/** 与 core/credits/period.ts 保持同一套边界：周从周一开始，自定义按 UTC 固定天数分桶 */
export function periodStart(threshold: CreditThreshold, now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  if (threshold.period === 'day') return d.getTime();
  if (threshold.period === 'week') {
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return d.getTime();
  }
  if (threshold.period === 'month') return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  const size = Math.min(365, Math.max(1, Math.floor(threshold.days ?? 7))) * DAY_MS;
  return Math.floor(now / size) * size;
}

function shortDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

/** 卡片上的周期注记，例如「本期 11/1 起 · 每月滚动 · 还剩 14 天」 */
export function creditCycleLabel(threshold: CreditThreshold, now: number): string {
  const start = periodStart(threshold, now);
  const next = threshold.period === 'month'
    ? new Date(new Date(start).getFullYear(), new Date(start).getMonth() + 1, 1).getTime()
    : threshold.period === 'day'
      ? start + DAY_MS
      : threshold.period === 'week'
        ? start + 7 * DAY_MS
        : start + Math.min(365, Math.max(1, Math.floor(threshold.days ?? 7))) * DAY_MS;
  const leftDays = Math.max(0, Math.ceil((next - now) / DAY_MS));
  const name = threshold.period === 'day' ? '每日' : threshold.period === 'week' ? '每周'
    : threshold.period === 'month' ? '每月' : `每 ${threshold.days ?? 7} 天`;
  return `本期 ${shortDate(start)} 起 · ${name}滚动 · 还剩 ${leftDays} 天`;
}
