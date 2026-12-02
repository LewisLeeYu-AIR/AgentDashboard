import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AgentSnapshot } from '../../../core/types';
import { presentAgent } from '../../lib/agent-presentation';
import { AgentPod } from './AgentPod';
import { ToolUsagePanel } from './ToolUsagePanel';
const now = Date.now();
const account: AgentSnapshot = {
  id: 'deepseek-harness:account', toolId: 'deepseek-harness', providerName: 'DeepSeek 账号', name: 'DeepSeek Harness · DeepSeek 账号',
  source: 'api', health: 'ok', fetchedAt: new Date(now).toISOString(),
  primary: { kind: 'absolute', value: 111.36, unit: 'cny', threshold: null },
  secondary: { kind: 'absolute', value: 1.27, unit: 'cny', threshold: null }, burn: null, reset: null,
};
describe('tool dashboard presentation', () => {
  it('shows only the primary top-up balance without mutating the snapshot', () => {
    const html = renderToStaticMarkup(createElement(AgentPod, { agent: account, now, bootPhase: 'done', selfTesting: false }));
    expect(html).toContain('充值余额'); expect(html).not.toContain('赠金余额'); expect(html).toContain('111.36');
    expect(html).toContain('agent-pod__name'); expect(html).toContain('数据概览');
    expect(account.primary).not.toHaveProperty('displayLabel');
  });
  it('provides an actionable empty state instead of a zero account balance', () => {
    const agent: AgentSnapshot = { ...account, id: 'hermes:empty', toolId: 'hermes', name: 'Hermes · 未配置', providerName: '未配置', health: 'no-data', secondary: null };
    const html = renderToStaticMarkup(createElement(ToolUsagePanel, { agent, freshness: 'fresh' }));
    expect(html).toContain('请先在 Hermes 中配置模型服务商');
    expect(html).toContain('等待读数'); expect(html).not.toContain('111.36');
  });
  it('auth-required points at the rejected API Key instead of asking the user to re-login', () => {
    // 工具本身登录态正常，是仪表盘选错凭据导致服务商 401/403；「重新登录」会引导无效操作。
    const agent: AgentSnapshot = { ...account, id: 'hermes:auth', toolId: 'hermes', name: 'Hermes · DeepSeek',
      providerName: 'DeepSeek', health: 'auth-required', secondary: null };
    const html = renderToStaticMarkup(createElement(ToolUsagePanel, { agent, freshness: 'fresh' }));
    expect(html).toContain('服务商拒绝了凭据，请检查 Hermes 中该服务商的 API Key');
    expect(html).not.toContain('重新登录');
    expect(html).not.toContain('111.36');
  });
  it('keeps a prior reading visible during a network failure', () => {
    const html = renderToStaticMarkup(createElement(ToolUsagePanel, { agent: presentAgent({ ...account, health: 'unreachable' }), freshness: 'fresh' }));
    expect(html).toContain('111.36'); expect(html).toContain('上次成功读数'); expect(html).toContain('稍后自动重试');
  });
  it('distinguishes expired usage from absent usage', () => {
    const html = renderToStaticMarkup(createElement(ToolUsagePanel, { agent: presentAgent(account), freshness: 'expired' }));
    expect(html).toContain('读数已过期'); expect(html).not.toContain('暂无记录'); expect(html).not.toContain('111.36');
  });
  it('shows direct credit balances and total instead of treating them as Token usage', () => {
    const agent: AgentSnapshot = { ...account, toolId: undefined, id: 'workbuddy', name: 'WorkBuddy',
      primary: { kind: 'ratio', ratio: .8, remaining: 250.5, limit: 300, unit: 'point', resetsAt: null, window: { kind: 'custom', durationMs: null, startsAt: null } }, secondary: null };
    const html = renderToStaticMarkup(createElement(AgentPod, { agent, now, bootPhase: 'done', selfTesting: false }));
    expect(html).toContain('账户积分'); expect(html).toContain('250.5'); expect(html).toContain('>总量<'); expect(html).not.toContain('>tok<');
  });
});
