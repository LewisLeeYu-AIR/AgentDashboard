// 积分统计周期：本期已用 = 自本轮起点以来的积分消耗。
// 周从周一开始；月与年是「当月/当年」；自定义按 epoch 对齐的固定天数分桶，
// 这样同一配置在任何时间计算都得到同一批边界，不需要额外的状态文件。
import type { CreditPeriod, CreditThreshold } from './types.js';

const DAY_MS = 86_400_000;

export interface Window {
  from: string;
  to: string;
}

function dayStart(now: number): Date {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d;
}

/** 当前周期的起止；week/month 用本地日历边界，custom 以 epoch 0 为基准分桶 */
export function periodWindow(period: CreditPeriod, now: number, days = 7): Window {
  const today = dayStart(now);
  if (period === 'day') {
    const from = today.getTime();
    return { from: new Date(from).toISOString(), to: new Date(from + DAY_MS).toISOString() };
  }
  if (period === 'week') {
    const d = new Date(today);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    const from = d.getTime();
    return { from: new Date(from).toISOString(), to: new Date(from + 7 * DAY_MS).toISOString() };
  }
  if (period === 'month') {
    const start = new Date(today.getFullYear(), today.getMonth(), 1);
    const end = new Date(today.getFullYear(), today.getMonth() + 1, 1);
    return { from: start.toISOString(), to: end.toISOString() };
  }
  const size = Math.min(365, Math.max(1, Math.floor(days))) * DAY_MS;
  // UTC 对齐：跨时区一致，且不受夏令时影响
  const bucket = Math.floor(now / size) * size;
  return { from: new Date(bucket).toISOString(), to: new Date(bucket + size).toISOString() };
}

