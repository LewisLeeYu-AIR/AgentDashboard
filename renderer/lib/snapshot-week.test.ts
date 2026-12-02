import { expect, it } from 'vitest';
import type { AgentSnapshot, HistoryPoint, Metric } from '../../core/types';
import { snapshotWeek } from './snapshot-week';

const now = Date.parse('2026-11-22T12:00:00Z');
const balance = (value: number): Metric => ({ kind: 'absolute', unit: 'usd', value, threshold: null });
const agent: AgentSnapshot = { id: 'quota', name: 'Quota', health: 'ok', source: 'api',
  primary: balance(100), secondary: null, burn: null, reset: null, fetchedAt: new Date(now).toISOString() };
function point(date: string, primary: Metric): HistoryPoint {
  return { fetchedAt: date, primary, source: 'api', tokenPeriod: primary.kind === 'counter' ? primary.period : null };
}

it('keeps seven dates and distinguishes single samples, zero use and top-ups', () => {
  const history = [
    point('2026-11-19T01:00Z', balance(8)),
    point('2026-11-20T01:00Z', balance(5)), point('2026-11-20T02:00Z', balance(5)),
    point('2026-11-21T01:00Z', balance(2)), point('2026-11-21T02:00Z', balance(20)),
    point('2026-11-21T03:00Z', balance(18)),
  ];
  expect(snapshotWeek(agent, now, history).days.map(d => d.value)).toEqual([null, null, null, null, 0, 2, null]);
});

it('excludes the decrease across quota resets', () => {
  const quota = (remaining: number, resetsAt: string): Metric => ({ kind: 'ratio', remaining, limit: 100,
    unit: 'msg', ratio: remaining / 100, resetsAt, window: { kind: 'fiveHour', durationMs: 18_000_000, startsAt: null } });
  const first = quota(70, '2026-11-22T03:00Z');
  const second = quota(60, '2026-11-22T08:00Z');
  const readings = [point('2026-11-22T02:00Z', first), point('2026-11-22T04:00Z', second)];
  expect(snapshotWeek({ ...agent, primary: second }, now, readings).days[6].value).toBeNull();
});
