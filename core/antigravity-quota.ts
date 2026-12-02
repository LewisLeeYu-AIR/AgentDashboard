import type { AgentSnapshot, RatioMetric } from './types.js';

export interface AntigravityQuotaWindow {
  remainingFraction: number | null;
  resetsAt: string | null;
}

export interface AntigravityQuotaGroup {
  name: string;
  fiveHour: AntigravityQuotaWindow | null;
  weekly: AntigravityQuotaWindow | null;
}

export const groupNamePattern = /^[\p{L}\p{N}][\p{L}\p{N} .&+()/'_-]{0,95}$/u;

export function quotaMetric(group: AntigravityQuotaGroup, kind: 'fiveHour' | 'weekly'): RatioMetric | null {
  const bucket = group[kind];
  if (bucket?.remainingFraction == null) return null;
  return {
    kind: 'ratio', unit: 'pct', ratio: bucket.remainingFraction, remaining: null, limit: null,
    resetsAt: bucket.resetsAt, window: { kind, durationMs: kind === 'fiveHour' ? 18_000_000 : 604_800_000, startsAt: null },
  };
}

export function selectedQuotaGroup(groups: AntigravityQuotaGroup[], name?: string | null) {
  return groups.find(group => group.name === name)
    ?? groups.find(group => group.fiveHour?.remainingFraction != null || group.weekly?.remainingFraction != null)
    ?? groups[0];
}

export function applyQuotaGroup(agent: AgentSnapshot, group: AntigravityQuotaGroup): AgentSnapshot {
  const fiveHour = quotaMetric(group, 'fiveHour');
  const weekly = quotaMetric(group, 'weekly');
  if (!fiveHour && !weekly) return { ...agent, health: agent.health === 'ok' ? 'no-data' : agent.health,
    hasReading: false, primary: { kind: 'ratio', unit: 'pct', ratio: 0, remaining: null, limit: null,
      resetsAt: null, window: { kind: group.fiveHour ? 'fiveHour' : 'weekly', durationMs: null, startsAt: null } },
    secondary: null };
  return { ...agent, primary: fiveHour ?? weekly!, secondary: fiveHour ? weekly : null, hasReading: undefined };
}
