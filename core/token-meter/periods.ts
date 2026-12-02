import type { TokenRange } from './types.js';

export type MeterPeriod = 'day' | 'calendar-week' | 'rolling-5h' | 'last-7-days' | 'last-30-days' | 'last-90-days';
export const TOKEN_HISTORY_DAYS = 90;
const DAY = 86_400_000;
const dateFormats = new Map<string, Intl.DateTimeFormat>();

export function dateKey(at: number, timeZone: string): string {
  let format = dateFormats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    if (dateFormats.size >= 16) dateFormats.clear();
    dateFormats.set(timeZone, format);
  }
  const parts = format.formatToParts(at);
  const get = (type: string) => parts.find((part) => part.type === type)!.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}
export function shiftDate(date: string, days: number): string {
  return new Date(Date.parse(`${date}T12:00:00Z`) + days * DAY).toISOString().slice(0, 10);
}
function midnight(date: string, timeZone: string): number {
  const wall = Date.parse(`${date}T00:00:00Z`);
  let at = wall;
  const format = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  for (let i = 0; i < 4; i += 1) {
    const parts = format.formatToParts(at);
    const get = (type: string) => parts.find((p) => p.type === type)!.value;
    const local = Date.parse(`${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}:${get('second')}Z`);
    const next = at + wall - local;
    // 收敛即当地 00:00:00，结果必然落在目标日期
    if (next === at) return at;
    at = next;
  }
  // 4 次迭代未收敛：当天 00:00 因夏令时跳时而不存在（如圣地亚哥 9 月、哈瓦那 3 月）。
  // 在 ±15 小时内二分查找「当地日期首次等于 date」的时刻（时区偏移最大 ±14 小时）。
  let low = wall - 15 * 3_600_000, high = wall + 15 * 3_600_000;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (dateKey(middle, timeZone) < date) low = middle; else high = middle;
  }
  if (dateKey(high, timeZone) !== date) throw new Error('unsupported-local-date');
  return high;
}

export function periodRange(period: MeterPeriod, now = Date.now(), timeZone = 'Asia/Shanghai'): TokenRange {
  const day = dateKey(now, timeZone); // 同时验证 IANA 时区。
  let from: number;
  switch (period) {
    case 'rolling-5h': from = now - 5 * 3_600_000; break;
    case 'day': from = midnight(day, timeZone); break;
    case 'last-7-days': from = midnight(shiftDate(day, -6), timeZone); break;
    case 'last-30-days': from = midnight(shiftDate(day, -29), timeZone); break;
    case 'last-90-days': from = midnight(shiftDate(day, 1 - TOKEN_HISTORY_DAYS), timeZone); break;
    case 'calendar-week': {
      const weekday = new Date(`${day}T12:00:00Z`).getUTCDay();
      from = midnight(shiftDate(day, -((weekday + 6) % 7)), timeZone);
      break;
    }
    default: throw new Error('invalid-period');
  }
  return { from: new Date(from).toISOString(), to: new Date(now + 1).toISOString(), timeZone };
}

export function validateRange(range: TokenRange, maxDays = TOKEN_HISTORY_DAYS + 1): void {
  const iso = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/;
  const from = Date.parse(range.from), to = Date.parse(range.to);
  if (!iso.test(range.from) || !iso.test(range.to) || !Number.isFinite(from) || !Number.isFinite(to)
    || from >= to || to - from > maxDays * DAY) throw new Error('invalid-range');
  dateKey(from, range.timeZone);
}

export function rangeDays(range: TokenRange): string[] {
  const result: string[] = [];
  const end = dateKey(Date.parse(range.to) - 1, range.timeZone);
  for (let date = dateKey(Date.parse(range.from), range.timeZone); date <= end; date = shiftDate(date, 1)) result.push(date);
  return result;
}
