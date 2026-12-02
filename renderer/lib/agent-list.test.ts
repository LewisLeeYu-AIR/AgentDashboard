import { describe, expect, it } from 'vitest';
import type { AgentSnapshot } from '../../core/types';
import { selectVisibleAgents } from './agent-list';

const now = Date.parse('2026-11-19T10:00:00Z');

function agent(id: string, fields: Partial<AgentSnapshot> = {}): AgentSnapshot {
  return {
    id, name: id, health: 'ok', source: 'api', fetchedAt: new Date(now).toISOString(),
    primary: { kind: 'absolute', value: 20, unit: 'usd', threshold: null },
    secondary: null, burn: null, reset: null, ...fields,
  };
}

function hermes(id: string, fields: Partial<AgentSnapshot> = {}): AgentSnapshot {
  return agent(id, { toolId: 'hermes', providerName: 'OpenRouter', ...fields });
}

describe('selectVisibleAgents', () => {
  it('preserves input order and keeps one readable Hermes before a newer unreadable one', () => {
    const readable = hermes('active', { fetchedAt: new Date(now - 1000).toISOString() });
    const unreadable = hermes('unreadable', { health: 'no-data' });
    const deepseek = hermes('deepseek', { providerName: 'DeepSeek Chat' });
    const codex = agent('codex');
    const input = Object.freeze([unreadable, codex, deepseek, readable]);
    expect(selectVisibleAgents(input, now)).toEqual([codex, readable]);
    expect(input).toHaveLength(4);
  });

  it('prefers the latest timestamp and preserves input order on ties', () => {
    const older = hermes('older', { fetchedAt: new Date(now - 1000).toISOString() });
    const newest = hermes('newest');
    expect(selectVisibleAgents([older, newest, hermes('tied')], now)).toEqual([newest]);
  });

  it('preserves the existing fallback when only DeepSeek is configured', () => {
    const only = hermes('deepseek', { providerName: 'DeepSeek' });
    expect(selectVisibleAgents([only], now)).toEqual([only]);
    expect(selectVisibleAgents([], now)).toEqual([]);
  });
});
