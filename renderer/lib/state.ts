import type { AgentSnapshot, Freshness, Metric, RatioMetric, ResetEligibility } from '../../core/types';
import { clamp } from './gauge-math';

export function weeklyQuota(agent: AgentSnapshot) {
  if (agent.source === 'mock') return undefined;
  return [agent.primary, agent.secondary].find((metric): metric is RatioMetric =>
    metric?.kind === 'ratio' && metric.window.kind === 'weekly' && metric.window.durationMs === 7 * 86_400_000);
}

export function getFreshness(agent: AgentSnapshot, now: number): Freshness {
  if (agent.hasReading === false) return 'expired';
  const age = Math.max(0, now - new Date(agent.fetchedAt).getTime());
  const creditInterval = (agent.id === 'workbuddy') ? agent.refreshIntervalSec : undefined;
  const freshLimit = creditInterval ? creditInterval * 1000 : agent.source === 'manual' ? 10 * 60_000 : 5 * 60_000;
  const expiredLimit = creditInterval ? freshLimit + 60 * 60_000 : agent.source === 'manual' ? 30 * 60_000 : 60 * 60_000;
  if (age > expiredLimit) return 'expired';
  if (age > freshLimit) return 'stale';
  return 'fresh';
}

export function shouldShowValues(health: AgentSnapshot['health'], freshness: Freshness): boolean {
  return health !== 'auth-required' && health !== 'no-data' && freshness !== 'expired';
}

/**
 * 积分型读数的 core 契约是「已用」（历史面板按增量统计消耗），
 * 但表盘是余额语义：指针、额度弧与中心读数都显示「剩余 = 总量 − 已用」。
 */
export function metricRatio(metric: Metric): number | null {
  if (metric.kind === 'ratio') return clamp(metric.ratio);
  if (metric.kind === 'absolute' && metric.unit === 'point') return null;
  if (metric.kind === 'absolute' && metric.threshold !== null && metric.threshold > 0) {
    return clamp(metric.value / metric.threshold);
  }
  return null;
}

/** 账户积分的量程只影响指针，不改变服务商返回的真实读数。 */
export function creditAccountScale(metric: Metric, threshold: number | null | undefined): Metric {
  if (metric.kind !== 'ratio' || metric.unit !== 'point' || metric.remaining === null
    || threshold == null || threshold <= 0) return metric;
  return { ...metric, ratio: clamp(metric.remaining / threshold) };
}

export function needleRatio(
  metric: Metric,
  health: AgentSnapshot['health'],
  freshness: Freshness,
): number | null {
  if (health === 'auth-required' || health === 'no-data') return null;
  if (freshness === 'expired' && health !== 'unreachable') return metricRatio(metric) === null ? null : 0;
  return metricRatio(metric);
}

/**
 * 积分读数与余额同口径：比例是「剩余 ÷ 总量」，低于 20% 视为额度紧张；
 * 与时间弧比较时，剩余比例明显落后于时间进度则提示超额消耗。
 */
export function isSpentMetric(metric: Metric): boolean {
  return metric.kind === 'absolute' && metric.unit === 'point';
}

export function quotaTone(metric: Metric, timeRatio: number | null): 'normal' | 'warning' | 'danger' | null {
  const ratio = metricRatio(metric);
  if (ratio === null) return null;
  if (ratio <= 0.2) return 'danger';
  if (timeRatio !== null && timeRatio - ratio > 0.15) return 'warning';
  return 'normal';
}

export function timeRatio(metric: Metric, now: number): number | null {
  if (metric.kind !== 'ratio' || metric.window.durationMs === null || metric.resetsAt === null) {
    return null;
  }
  const remaining = new Date(metric.resetsAt).getTime() - now;
  return clamp(remaining / metric.window.durationMs);
}

export type ResetVisualState = 'none' | 'empty' | 'available' | 'unavailable';

export function resetVisualState(reset: ResetEligibility | null, now: number) {
  if (reset === null) return { state: 'none' as ResetVisualState, expiring: false };
  if (reset.count === 0) return { state: 'empty' as ResetVisualState, expiring: false };
  const expiring = reset.expiresAt !== null
    && new Date(reset.expiresAt).getTime() - now <= 7 * 24 * 60 * 60_000;
  return {
    state: (reset.usable ? 'available' : 'unavailable') as ResetVisualState,
    expiring,
  };
}
