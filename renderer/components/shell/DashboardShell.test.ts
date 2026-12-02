import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AgentSnapshot, SnapshotSet } from '../../../core/types';
import { creditAccountScale } from '../../lib/state';
import { DashboardShell } from './DashboardShell';

vi.mock('./ThemeToggle', () => ({ ThemeToggle: () => null }));

const now = Date.parse('2026-11-06T12:00:00Z');

function renderDashboard(agents: AgentSnapshot[], errors: SnapshotSet['errors'] = []): string {
  return renderToStaticMarkup(createElement(DashboardShell, {
    snapshot: { agents, fetchedAt: new Date(now).toISOString(), errors },
    now, refreshing: false, announcement: '', bootPhase: 'done', selfTesting: false,
    connection: 'online', error: null, onRefresh: () => {},
  }));
}

function agent(id: string, name: string): AgentSnapshot {
  return {
    id, name, health: 'ok', source: 'api', fetchedAt: new Date(now).toISOString(),
    primary: {
      kind: 'ratio', ratio: 0.9, remaining: null, limit: null, unit: 'pct',
      resetsAt: null, window: { kind: 'fiveHour', durationMs: null, startsAt: null },
    },
    secondary: null, burn: null, reset: null,
  };
}

describe('页面骨架', () => {
  const agents = [agent('claude-code', 'Claude Code'), agent('codex', 'Codex'), agent('zcode', 'Z Code')];

  it('下方不再有状态卡片与底部信息栏', () => {
    const html = renderDashboard(agents);
    expect(html).not.toContain('status-legend');
    expect(html).not.toContain('dashboard-footer');
    expect(html).not.toContain('秒自动刷新');
    expect(html).not.toContain('比例驱动指针');
  });

  it('页头品牌为 AGENTDASHBOARD 字标 + 副标 + 新 logo，不再是圆形秒表徽章', () => {
    const html = renderDashboard(agents);
    const header = html.match(/<header\b[\s\S]*?<\/header>/)![0];
    expect(header).toContain('AGENTDASHBOARD');
    expect(header).toContain('LOCAL QUOTA MONITOR');
    expect(header).toContain('brand__wordmark');
    expect(header).toContain('brand__mark');
    expect(header).not.toContain('brand__badge');
    expect(header).not.toContain('brand__icon');
  });

  it('Codex/ZCode 使用请求账本 Token 面板，CC 保留主指标历史，均不画演示折线', () => {
    const html = renderDashboard(agents);
    expect(html.match(/Weekly Usage \(7D\)/g)).toHaveLength(1);
    expect(html.match(/LOCAL REPORTED USAGE/g)).toHaveLength(2);
    expect(html).toContain('一周用量');
    expect(html).not.toContain('<polyline');
    expect(html).not.toContain('trend-panel');
  });

  it('仪表数量与顺序和快照一致', () => {
    const html = renderDashboard([agents[2], agents[0], agents[1]]);
    const pods = html.match(/<article\b[\s\S]*?<\/article>/g)!;
    expect(pods).toHaveLength(3);
    expect(pods[0]).toContain('Z Code');
    expect(pods[1]).toContain('Claude Code');
    expect(pods[2]).toContain('Codex');
  });
  it('单 agent 登录失效或断联只在上方状态栏显示，不额外弹出横幅', () => {
    const html = renderDashboard(agents, [
      { agentId: 'claude-code', code: 'provider-auth-required', message: '凭据失效' },
      { agentId: 'codex', code: 'provider-unreachable', message: '连接失败' },
    ]);
    const header = html.match(/<header\b[\s\S]*?<\/header>/)?.[0];
    expect(header).toContain('部分异常');
    expect(header).toContain('Claude Code：凭据失效；Codex：连接失败');
    expect(html).not.toContain('status-banner');
  });
});

describe('演示数据来源标识', () => {
  it('混用演示数据时仍保留真实 provider 的失败原因', () => {
    const html = renderDashboard([{ ...agent('zcode', 'Z Code'), source: 'mock' }], [
      { agentId: 'claude-code', code: 'provider-auth-required', message: '凭据失效' },
    ]);
    expect(html).toContain('DEMO · 演示数据');
    expect(html).toContain('凭据失效');
  });

  it('存在 mock 数据时在页头和对应仪表上明确标注 DEMO', () => {
    const html = renderDashboard([
      { ...agent('claude-code', 'Claude Code'), source: 'mock' },
      agent('zcode', 'Z Code'),
    ]);
    expect(html).toContain('DEMO · 演示数据');
    expect(html).toContain('演示读数不代表实际账户额度');
    expect(html).toContain('aria-label="Claude Code 数据来源：演示"');
    expect(html).not.toContain('aria-label="Z Code 数据来源：演示"');
  });

  it('真实数据仍与 agent 标识绑定，CC 余额与 Z Code 比例表不互换', () => {
    const cc: AgentSnapshot = { ...agent('claude-code', 'Claude Code'),
      primary: { kind: 'absolute', value: 11.79, unit: 'usd', threshold: null },
    };
    const zcode = agent('zcode', 'Z Code');
    const html = renderDashboard([cc, zcode]);
    const pods = html.match(/<article\b[\s\S]*?<\/article>/g)!;
    expect(pods[0]).toContain('Claude Code');
    expect(pods[0]).toContain('11.79');
    expect(pods[1]).toContain('Z Code');
    expect(pods[1]).not.toContain('11.79');
    expect(html).not.toContain('DEMO · 演示数据');
  });
});

describe('积分型 Agent', () => {
  function creditsAgent(id: string, name: string): AgentSnapshot {
    return {
      id, name, health: 'ok', source: 'api', fetchedAt: new Date(now).toISOString(),
      primary: { kind: 'absolute', value: 188.25, unit: 'point', threshold: 1000 },
      secondary: null, burn: null, reset: null,
    };
  }

  const mixed = [...[agent('claude-code', 'Claude Code'), agent('codex', 'Codex'), agent('zcode', 'Z Code')],
    creditsAgent('workbuddy', 'WorkBuddy'), creditsAgent('qoder', 'Qoder')];

  it('积分卡用「已用积分」面板，且不套用 Token / 一周用量面板', () => {
    const html = renderDashboard(mixed);
    expect(html.match(/CREDITS SPENT · 7D/g)).toHaveLength(2);
    expect(html.match(/LOCAL REPORTED USAGE/g)).toHaveLength(2);
    expect(html.match(/Weekly Usage \(7D\)/g)).toHaveLength(1);
    expect(html.match(/<article\b/g)).toHaveLength(5);
  });

  it('本机积分只显示真实已用值，不从阈值按比例反推剩余', () => {
    const html = renderDashboard(mixed);
    const pods = html.match(/<article\b[\s\S]*?<\/article>/g)!;
    const workbuddy = pods.find((pod) => pod.includes('WorkBuddy'))!;
    expect(workbuddy).toContain('188.3');
    expect(workbuddy).toContain('本机已用积分');
    expect(workbuddy).not.toContain('剩余积分 · 对总量');
    expect(workbuddy).not.toContain('余量不足');
  });

  it('账户积分以阈值为满量程：余额超过阈值时指针满格且显示真实余额', () => {
    const account: AgentSnapshot = {
      id: 'workbuddy', name: 'WorkBuddy', health: 'ok', source: 'api',
      fetchedAt: new Date(now).toISOString(),
      primary: creditAccountScale({
        kind: 'ratio', ratio: 0.72, remaining: 5123.45, limit: 7109, unit: 'point',
        resetsAt: null, window: { kind: 'custom', durationMs: null, startsAt: null },
      }, 5000),
      secondary: null, burn: null, reset: null,
    };
    const html = renderDashboard([account]);
    const pod = html.match(/<article\b[\s\S]*?<\/article>/g)![0];
    expect(pod).toContain('5123.45');
    expect(pod).toContain('剩余积分');
    expect(pod).toContain('rotate(405deg)');
    expect(pod).not.toContain('余量不足');
    // 服务商直供的账户积分不应再标成「本机用量」或窗口比例口径
    expect(pod).toContain('账户积分 · 服务商读数');
    expect(pod).not.toContain('积分与本机用量');
    expect(pod).not.toContain('dial-basis');
  });

  it('账户积分未设阈值时按服务商总量比例显示，不编造满量程', () => {
    const account: AgentSnapshot = {
      id: 'workbuddy', name: 'WorkBuddy', health: 'ok', source: 'api',
      fetchedAt: new Date(now).toISOString(),
      primary: creditAccountScale({
        kind: 'ratio', ratio: 0.72, remaining: 5123.45, limit: 7109, unit: 'point',
        resetsAt: null, window: { kind: 'custom', durationMs: null, startsAt: null },
      }, null),
      secondary: null, burn: null, reset: null,
    };
    const html = renderDashboard([account]);
    const pod = html.match(/<article\b[\s\S]*?<\/article>/g)![0];
    // 阈值缺失时 creditAccountScale 原样返回，表盘按 72% 而非满格
    expect(pod).toContain('5123.45');
    expect(pod).not.toContain('rotate(405deg)');
  });

  it('积分卡的降级来源不再计入顶部「部分异常」', () => {
    const html = renderDashboard([creditsAgent('qoder', 'Qoder')], [
      { agentId: 'qoder', code: 'provider-degraded', message: '本机记录 · 已用 33.67 积分' },
    ]);
    expect(html).not.toContain('status-banner');
    expect(html).toContain('CORE 已连接');
  });
});
