import { WORKBUDDY_CREDIT_HISTORY_DAYS, type CreditUsageReading } from '../../core/credits/types';
import { dateKey, shiftDate } from '../../core/token-meter/periods';
import type { HistoryPoint } from '../../core/types';

export interface WorkbuddyCreditHistory {
  source: CreditUsageReading['source'] | null;
  days: { date: string; value: number | null }[];
}

export function workbuddyCreditHistory(points: readonly HistoryPoint[], now: number,
  current?: CreditUsageReading): WorkbuddyCreditHistory {
  const timeZone = 'Asia/Shanghai';
  const today = dateKey(now, timeZone);
  const days = Array.from({ length: WORKBUDDY_CREDIT_HISTORY_DAYS }, (_, index) => ({
    date: shiftDate(today, index + 1 - WORKBUDDY_CREDIT_HISTORY_DAYS), value: null as number | null,
  }));
  const byDate = new Map(days.map((day) => [day.date, day]));
  const observations = points.map((point) => ({ at: Date.parse(point.fetchedAt), reading: point.creditUsage }))
    .filter(({ at }) => Number.isFinite(at) && at <= now)
    .sort((a, b) => a.at - b.at);
  const scope = current ?? observations.reduce<CreditUsageReading | undefined>(
    (latest, { reading }) => reading ?? latest, undefined);
  for (let index = 1; index < observations.length; index += 1) {
    const { at, reading } = observations[index];
    const prev = observations[index - 1];
    if (!reading || !prev.reading || reading.scope !== scope?.scope || reading.source !== scope.source
      || prev.reading.scope !== reading.scope || prev.reading.source !== reading.source
      || prev.reading.counter !== reading.counter || reading.used < prev.reading.used) continue;
    const date = dateKey(at, timeZone);
    const day = byDate.get(date);
    if (day && dateKey(prev.at, timeZone) === date) {
      const total = (day.value ?? 0) + (reading.used - prev.reading.used);
      if (Number.isFinite(total)) day.value = total;
    }
  }
  return { source: scope?.source ?? null, days };
}
