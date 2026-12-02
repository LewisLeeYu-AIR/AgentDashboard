import { describe, expect, it } from 'vitest';
import type { AgentSnapshot } from '../../core/types';
import { presentWalletAgent } from './wallet-presentation';

const now = Date.parse('2026-11-19T10:00:00Z');
const agent: AgentSnapshot = {
  id: 'hermes:demo', toolId: 'hermes', name: 'Hermes · OpenRouter', providerName: 'OpenRouter',
  health: 'ok', source: 'api', fetchedAt: new Date(now).toISOString(),
  primary: { kind: 'absolute', value: 20, unit: 'usd', threshold: null },
  secondary: null, burn: null, reset: null,
};

describe('presentWalletAgent', () => {
  it('uses the tool name and provider', () => {
    expect(presentWalletAgent(agent, now)).toMatchObject({
      title: 'Hermes', provider: 'OpenRouter', label: '正常', tone: 'ok', demo: false,
    });
  });

  it.each([
    [{ providerName: '未配置' }, '待配置', 'muted'],
    [{ source: 'mock' }, '演示', 'muted'],
    [{ health: 'auth-required' }, '需登录', 'danger'],
    [{ health: 'unreachable' }, '离线', 'danger'],
    [{ health: 'no-data' }, '无数据', 'muted'],
    [{ fetchedAt: '2026-11-18T10:00:00Z' }, '数据过期', 'muted'],
    [{ fetchedAt: '2026-11-19T09:50:00Z' }, '数据陈旧', 'muted'],
  ] as [Partial<AgentSnapshot>, string, string][])('presents %j as %s', (fields, label, tone) => {
    expect(presentWalletAgent({ ...agent, ...fields }, now)).toMatchObject({ label, tone });
  });

  it('shows demo even when the provider is unconfigured and keeps non-tool subtitles', () => {
    expect(presentWalletAgent({ ...agent, providerName: '未配置', source: 'mock' }, now))
      .toMatchObject({ provider: '服务商待配置', demo: true });
    const credits = { ...agent, toolId: undefined, providerName: undefined, name: 'WorkBuddy' };
    expect(presentWalletAgent(credits, now).provider).toBe('额度与本机用量');
    const primary = { kind: 'absolute', value: 20, unit: 'point', threshold: null } as const;
    expect(presentWalletAgent({ ...credits, primary }, now).provider).toBe('积分与本机用量');
  });
});
