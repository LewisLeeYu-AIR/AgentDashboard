import { describe, expect, it } from 'vitest';
import type { AgentSnapshot, SnapshotSet } from '../../core/types';
import { summarizeSnapshot } from './snapshot-summary';

const now = Date.parse('2026-11-19T10:00:00Z');
const fetchedAt = new Date(now).toISOString();
const agent: AgentSnapshot = {
  id: 'credits', name: 'WorkBuddy', health: 'ok', source: 'api', fetchedAt,
  primary: { kind: 'absolute', value: 20, unit: 'point', threshold: null },
  secondary: null, burn: null, reset: null,
};

describe('summarizeSnapshot', () => {
  it('filters expected fallbacks and includes demo and real error messages', () => {
    const unavailable = { ...agent, id: 'hermes', providerName: '未配置', health: 'no-data' } as const;
    const failure = { agentId: 'demo', code: 'provider-auth-required', message: '凭据失效' };
    const snapshot: SnapshotSet = {
      agents: [agent, unavailable, { ...agent, id: 'demo', name: '示例', source: 'mock' }],
      fetchedAt,
      errors: [
        { agentId: 'credits', code: 'provider-degraded', message: '本机积分' },
        { agentId: 'hermes', code: 'provider-no-data', message: '未配置' },
        failure,
      ],
    };
    const summary = summarizeSnapshot(snapshot, now, 'online');
    expect(summary.visibleAgents).toEqual(snapshot.agents);
    expect(summary.notableErrors).toEqual([failure]);
    expect(summary.hasMock).toBe(true);
    expect(summary.sourceLabel).toBe('DEMO · 演示数据');
    expect(summary.snapshotMessage).toContain('示例：凭据失效');
    expect(summary.snapshotMessage).not.toContain('本机积分');
    expect(summarizeSnapshot(snapshot, now, 'offline').sourceLabel).toBe('CORE 离线');
  });

  it('distinguishes healthy snapshots and real failures', () => {
    const snapshot = { agents: [agent], fetchedAt, errors: [] };
    expect(summarizeSnapshot(snapshot, now, 'online').sourceLabel).toBe('CORE 已连接');
    const failure = { agentId: 'missing', code: 'error', message: '读取失败' };
    expect(summarizeSnapshot({ ...snapshot, errors: [failure] }, now, 'online')).toMatchObject({
      hasMock: false, sourceLabel: '部分异常', snapshotMessage: 'missing：读取失败',
    });
  });

  it('横幅文案：去掉句末句号、用「；」分隔、不直接显示内部 id', () => {
    const snapshot: SnapshotSet = {
      agents: [], fetchedAt,
      errors: [
        { agentId: 'hermes:1a2b', code: 'provider-no-data', message: 'hermes:1a2b 探测返回 no-data。' },
        { agentId: '(manual)', code: 'manual-invalid', message: 'manual.json 不是合法 JSON，已忽略全部条目。' },
        { agentId: 'demo', code: 'provider-error', message: '读取失败' },
      ],
    };
    expect(summarizeSnapshot(snapshot, now, 'online').snapshotMessage).toBe(
      'Hermes：hermes:1a2b 探测返回 no-data；manual.json 不是合法 JSON，已忽略全部条目；demo：读取失败');
  });
});
