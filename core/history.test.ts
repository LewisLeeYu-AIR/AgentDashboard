import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { SnapshotHistory } from './history.js';
import { buildMockSnapshot } from './providers/mock.js';
import type { AgentSnapshot, SnapshotSet } from './types.js';

const dir = mkdtempSync(join(tmpdir(), 'agentdash-history-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const at = Date.parse('2026-11-06T12:00:00Z');
const sample = (ms = at): AgentSnapshot => ({ ...buildMockSnapshot('codex', 'normal'), source: 'api', fetchedAt: new Date(ms).toISOString() });
const set = (...agents: AgentSnapshot[]): SnapshotSet => ({ agents, fetchedAt: new Date(at).toISOString(), errors: [] });

describe('真实快照历史', () => {
  it('只采集成功的真实读数，mock/错误/重复轮询不补点', () => {
    const history = new SnapshotHistory(join(dir, 'valid.json'), () => at);
    history.record(set(sample(at - 120_000)));
    history.record(set(sample(at - 120_000)));
    history.record(set({ ...sample(), health: 'unreachable' }));
    history.record(set({ ...sample(), source: 'mock' }));
    history.record(set(sample()));
    expect(history.read().agents[0].points.map((point) => point.fetchedAt))
      .toEqual([new Date(at - 120_000).toISOString(), new Date(at).toISOString()]);
    expect(history.read().error).toBeNull();
  });

  it('同一分钟只保留最新实际读数，保留真实时间，不用采集时间替换', () => {
    const history = new SnapshotHistory(join(dir, 'minute.json'), () => at + 30_000);
    history.record(set(sample(at + 1000)));
    history.record(set(sample(at + 2000)));
    history.record(set(sample(at + 1000)));
    expect(history.read().agents[0].points.map((point) => point.fetchedAt)).toEqual([new Date(at + 2000).toISOString()]);
  });

  it('持久化后可恢复，只保留最近七天，不接受未来时间', () => {
    const path = join(dir, 'retention.json');
    const history = new SnapshotHistory(path, () => at);
    history.record(set(sample(at - 8 * 86400_000), { ...sample(at - 86400_000), source: 'manual' }, sample(at + 60_000)));
    const restored = new SnapshotHistory(path, () => at);
    expect(restored.read().agents[0].points).toHaveLength(1);
    expect(restored.read().agents[0].points[0].source).toBe('manual');
    expect(new SnapshotHistory(path, () => at + 8 * 86400_000).read().agents).toEqual([]);
  });

  it('日志时间不变但 Token 口径改变时替换历史读数，不留下旧口径', () => {
    const history = new SnapshotHistory(join(dir, 'token-period.json'), () => at);
    const token: AgentSnapshot = { ...sample(),
      primary: { kind: 'absolute', value: 123, unit: 'token', threshold: null },
      burn: { kind: 'counter', value: 123, unit: 'token', period: 'week', periodStart: new Date(at).toISOString() },
    };
    history.record(set(token));
    history.record(set({ ...token,
      primary: { kind: 'absolute', value: 23, unit: 'token', threshold: null },
      burn: { ...token.burn!, value: 23, period: 'day' },
    }));
    expect(history.read().agents[0].points).toHaveLength(1);
    expect(history.read().agents[0].points[0]).toMatchObject({ tokenPeriod: 'day', primary: { value: 23 } });
  });

  it('仅 WorkBuddy 记录 90 天的积分历史，并保留已用计数的口径', () => {
    const path = join(dir, 'credit-retention.json');
    const history = new SnapshotHistory(path, () => at);
    const creditUsage = { used: 123.45, source: 'provider' as const, scope: 'a'.repeat(64), counter: 'b'.repeat(64) };
    history.record(set(sample(at - 8 * 86400_000),
      { ...sample(at - 91 * 86400_000), id: 'workbuddy', creditUsage },
      { ...sample(at - 89 * 86400_000), id: 'workbuddy', creditUsage }));
    const stored = new SnapshotHistory(path, () => at).read();
    expect(stored.agents.map((agent) => agent.agentId)).toEqual(['workbuddy']);
    expect(stored.agents[0].points).toHaveLength(1);
    expect(stored.agents[0].points[0].creditUsage).toEqual(creditUsage);
  });

  it('历史文件损坏时如实报错并保留原文件，不静默覆盖', () => {
    const path = join(dir, 'invalid.json');
    writeFileSync(path, '{invalid');
    const history = new SnapshotHistory(path, () => at);
    history.record(set(sample()));
    expect(history.read().error).toContain('历史文件');
    expect(readFileSync(path, 'utf8')).toBe('{invalid');
  });
});
