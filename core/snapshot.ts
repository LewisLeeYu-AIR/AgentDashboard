import type { AgentSnapshot, Health } from './types.js';

/** 不可用快照仅维持表盘结构；health 非 ok，hasReading=false 让 renderer 隐藏占位数值（0 不是读数）。 */
export function createPlaceholderSnapshot(
  id: string,
  name: string,
  health: Exclude<Health, 'ok'>,
  fetchedAt: string = new Date().toISOString(),
): AgentSnapshot {
  return {
    id, name, health, hasReading: false,
    primary: {
      kind: 'ratio', ratio: 0, remaining: null, limit: null, unit: 'pct',
      resetsAt: null,
      window: { kind: 'fiveHour', durationMs: null, startsAt: null },
    },
    secondary: null, burn: null, reset: null,
    fetchedAt, source: 'api',
  };
}
