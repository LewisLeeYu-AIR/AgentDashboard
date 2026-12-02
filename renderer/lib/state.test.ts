import { describe, expect, it } from 'vitest';
import type { AgentSnapshot, RatioMetric } from '../../core/types';
import {
  getFreshness,
  metricRatio,
  needleRatio,
  quotaTone,
  resetVisualState,
  shouldShowValues,
  timeRatio,
} from './state';

const now = new Date('2026-11-03T12:00:00Z').getTime();
const agent: AgentSnapshot = {
  id: 'agent-a',
  name: 'Agent A',
  health: 'ok',
  primary: {
    kind: 'ratio',
    ratio: 0.72,
    remaining: null,
    limit: null,
    unit: 'pct',
    resetsAt: new Date(now + 3.2 * 3600_000).toISOString(),
    window: { kind: 'fiveHour', durationMs: 5 * 3600_000, startsAt: null },
  },
  secondary: null,
  burn: null,
  reset: null,
  fetchedAt: new Date(now).toISOString(),
  source: 'mock',
};

function atAge(minutes: number): AgentSnapshot {
  return { ...agent, fetchedAt: new Date(now - minutes * 60_000).toISOString() };
}

describe('freshness and health', () => {
  it('积分在所选查询周期内不提前过期；超过周期一小时才隐藏读数', () => {
    const credit = { ...agent, id: 'workbuddy', source: 'api', refreshIntervalSec: 86400 } as const;
    expect(getFreshness(credit, now + 23 * 3600_000)).toBe('fresh');
    expect(getFreshness(credit, now + 24 * 3600_000 + 1)).toBe('stale');
    expect(getFreshness(credit, now + 25 * 3600_000 + 1)).toBe('expired');
    expect(getFreshness({ ...credit, id: 'workbuddy', refreshIntervalSec: 18000 }, now + 4 * 3600_000)).toBe('fresh');
  });
  it('uses 5/60 minute thresholds for automatic sources', () => {
    expect(getFreshness(atAge(5), now)).toBe('fresh');
    expect(getFreshness(atAge(6), now)).toBe('stale');
    expect(getFreshness(atAge(60), now)).toBe('stale');
    expect(getFreshness(atAge(61), now)).toBe('expired');
  });

  it('uses 10/30 minute thresholds for manual sources', () => {
    expect(getFreshness({ ...atAge(10), source: 'manual' }, now)).toBe('fresh');
    expect(getFreshness({ ...atAge(11), source: 'manual' }, now)).toBe('stale');
    expect(getFreshness({ ...atAge(31), source: 'manual' }, now)).toBe('expired');
  });

  it('hides values for auth, no-data and expired states', () => {
    expect(shouldShowValues('auth-required', 'fresh')).toBe(false);
    expect(shouldShowValues('no-data', 'fresh')).toBe(false);
    expect(shouldShowValues('ok', 'expired')).toBe(false);
    expect(shouldShowValues('unreachable', 'stale')).toBe(true);
  });

  it('zeros an expired needle but preserves the last unreachable position', () => {
    expect(needleRatio(agent.primary, 'ok', 'expired')).toBe(0);
    expect(needleRatio(agent.primary, 'unreachable', 'expired')).toBe(0.72);
    expect(needleRatio(agent.primary, 'no-data', 'fresh')).toBeNull();
  });
});

describe('quota semantics', () => {
  const metric = agent.primary as RatioMetric;

  it('derives time only when reset and duration are both known', () => {
    expect(timeRatio(metric, now)).toBeCloseTo(0.64, 2);
    expect(timeRatio({ ...metric, resetsAt: null }, now)).toBeNull();
    expect(timeRatio({ ...metric, window: { ...metric.window, durationMs: null } }, now)).toBeNull();
  });

  it('gives danger priority over over-consumption', () => {
    expect(quotaTone({ ...metric, ratio: 0.12 }, 0.9)).toBe('danger');
    expect(quotaTone({ ...metric, ratio: 0.41 }, 0.64)).toBe('warning');
    expect(quotaTone({ ...metric, ratio: 0.72 }, 0.64)).toBe('normal');
  });

  it('does not invent a ratio for a balance without a threshold', () => {
    expect(metricRatio({ kind: 'absolute', value: 42.6, unit: 'usd', threshold: null })).toBeNull();
  });

  it('treats credits as remaining balance: low remaining is danger', () => {
    expect(metricRatio({ kind: 'absolute', value: 88, unit: 'point', threshold: 100 })).toBeNull();
    expect(quotaTone({ kind: 'absolute', value: 18.8, unit: 'point', threshold: 100 }, null)).toBeNull();
    expect(quotaTone({ kind: 'absolute', value: 88, unit: 'point', threshold: 100 }, null)).toBeNull();
    // 余额型同口径：余量 < 20% 即危险
    expect(quotaTone({ kind: 'absolute', value: 18, unit: 'usd', threshold: 100 }, null)).toBe('danger');
  });

  it('derives reset availability and expiry independently', () => {
    expect(resetVisualState(null, now).state).toBe('none');
    expect(resetVisualState({ count: 0, usable: true, expiresAt: null }, now).state).toBe('empty');
    expect(resetVisualState({ count: 1, usable: false, expiresAt: null }, now).state).toBe('unavailable');
    expect(resetVisualState({ count: 1, usable: true, expiresAt: new Date(now + 3 * 86400000).toISOString() }, now).expiring).toBe(true);
  });
});
