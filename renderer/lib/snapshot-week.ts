import { dateKey, shiftDate } from '../../core/token-meter/periods';
import type { AgentSnapshot, HistoryPoint, Metric } from '../../core/types';
import { unitLabel } from './format';

export function snapshotDates(now: number, count = 7, timeZone = 'Asia/Shanghai'): string[] {
  const today = dateKey(now, timeZone);
  return Array.from({ length: count }, (_, i) => shiftDate(today, i + 1 - count));
}

export function weekDates(now: number, timeZone = 'Asia/Shanghai'): string[] {
  return snapshotDates(now, 7, timeZone);
}

function comparable(a: Metric, b: Metric): boolean {
  if (a.unit !== b.unit || a.kind !== b.kind) return false;
  if (a.kind === 'counter' && b.kind === 'counter') return a.period === b.period && a.periodStart === b.periodStart;
  if (a.kind === 'absolute' && b.kind === 'absolute') return a.threshold === b.threshold;
  return a.kind === 'ratio' && b.kind === 'ratio' && a.window.kind === b.window.kind
    && a.window.startsAt === b.window.startsAt && a.resetsAt === b.resetsAt && a.limit === b.limit
    && (a.remaining === null) === (b.remaining === null);
}

function quantity(metric: Metric): number {
  return metric.kind === 'ratio' ? metric.remaining ?? metric.ratio * 100 : metric.value;
}

export function snapshotHistoryDays(agent: AgentSnapshot, now: number, history: readonly HistoryPoint[], count = 7) {
  const dates = snapshotDates(now, count);
  const daily = new Map<string, number>();
  const current = agent.primary;
  const unit = current.kind === 'ratio' && current.remaining === null ? '百分点' : unitLabel(current.unit);
  const rising = current.kind === 'counter' || (!agent.toolId && current.kind === 'absolute' && current.unit === 'point');
  const period = current.unit === 'token'
    ? current.kind === 'counter' ? current.period : agent.burn?.period ?? null : null;
  let previous: HistoryPoint | undefined;
  let lastDay = '';
  for (const point of history) {
    const at = Date.parse(point.fetchedAt);
    if (!Number.isFinite(at) || at > now) continue;
    const metric = point.primary;
    const date = dateKey(at, 'Asia/Shanghai');
    if (point.source !== agent.source || point.tokenPeriod !== period || metric.kind !== current.kind || metric.unit !== current.unit
      || (metric.kind === 'ratio' && current.kind === 'ratio' && (metric.window.kind !== current.window.kind
        || (metric.remaining === null) !== (current.remaining === null)))
      || date < dates[0]) {
      previous = undefined;
      continue;
    }
    if (previous && lastDay === date && comparable(previous.primary, metric)) {
      const change = (quantity(metric) - quantity(previous.primary)) * (rising ? 1 : -1);
      if (change >= 0) daily.set(date, (daily.get(date) ?? 0) + change);
    }
    previous = point;
    lastDay = date;
  }
  return { unit, days: dates.map(date => ({ date, value: daily.get(date) ?? null })) };
}

export function snapshotWeek(agent: AgentSnapshot, now: number, history: readonly HistoryPoint[]) {
  return snapshotHistoryDays(agent, now, history, 7);
}
