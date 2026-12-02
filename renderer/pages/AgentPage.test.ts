import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AgentSnapshot } from '../../core/types';
import { AgentPage } from './AgentPage';

vi.mock('../components/shell/ThemeToggle', () => ({ ThemeToggle: () => null }));

const now = Date.parse('2026-11-19T10:00:00Z');
const agent: AgentSnapshot = {
  id: 'codex', name: 'Codex', health: 'ok', source: 'api', fetchedAt: new Date(now).toISOString(),
  primary: { kind: 'absolute', value: 12, unit: 'usd', threshold: null },
  secondary: null, burn: null, reset: null,
};

const weekly: AgentSnapshot['primary'] = {
  kind: 'ratio', ratio: 0.72, remaining: 72, limit: 100, unit: 'msg',
  resetsAt: '2026-11-21T10:00:00.000Z',
  window: { kind: 'weekly', startsAt: '2026-11-14T10:00:00.000Z', durationMs: 604_800_000 },
};
const zcode: AgentSnapshot = {
  ...agent, id: 'zcode', name: 'Z Code', primary: weekly,
  secondary: { ...weekly, resetsAt: '2026-11-19T13:00:00.000Z', window: {
    kind: 'fiveHour', startsAt: '2026-11-19T08:00:00.000Z', durationMs: 18_000_000,
  } },
  resetStatus: { health: 'ok', fetchedAt: agent.fetchedAt,
    fiveHourExpiresAt: ['2026-11-23T10:00:00.000Z', '2026-11-18T10:00:00.000Z'], weeklyExpiresAt: [] },
};

function render(fields: Partial<Parameters<typeof AgentPage>[0]>) {
  return renderToStaticMarkup(createElement(AgentPage, {
    now, connection: 'online', bootPhase: 'done', selfTesting: false, refreshing: false,
    errors: [], announcement: '', connectionError: null, removed: false, onBack: () => {},
    onRefresh: () => {}, ...fields,
  }));
}

function expectLaunchIcon(html: string | undefined, label: string, iconClass: string) {
  const button = html?.match(new RegExp(`<button [^>]*aria-label="启动 ${label}"[^>]*>[\\s\\S]*?</button>`))?.[0];
  expect(button).toContain(`title="启动 ${label}"`);
  expect(button).toContain(`class="agent-icon ${iconClass}"`);
  expect(button).toContain('aria-hidden="true"');
}

describe('AgentPage', () => {
  it('shows the chosen Antigravity group and its known reset date when the percentage is missing', () => {
    const quotaGroups = [{ name: 'Gemini', fiveHour: null, weekly: { remainingFraction: 0.72, resetsAt: null } },
      { name: 'Claude', fiveHour: { remainingFraction: null, resetsAt: '2026-11-19T13:00:00.000Z' }, weekly: null }];
    const html = render({ activeGroup: 'Claude', agent: { ...agent, id: 'antigravity', name: 'Antigravity',
      providerName: 'Google', health: 'no-data', hasReading: false, quotaGroups, primary: { ...weekly, ratio: 0 } } });
    expect(html).toContain('aria-label="模型组"');
    expect(html).toContain('<option selected="">Claude</option>');
    expect(html).toContain('Antigravity CLI · /usage');
    expect(html).toContain('<strong>—</strong>');
    expect(html).toContain('dateTime="2026-11-19T13:00:00.000Z"');
    expect(html).not.toContain('额度耗尽');
  });
  it('为每个 agent 详情页挂上对应品牌色的 data-agent-accent', () => {
    for (const [id, accent] of [
      ['claude-code', 'claude'], ['codex', 'codex'], ['zcode', 'zcode'],
      ['workbuddy', 'workbuddy'], ['deepseek-harness:a', 'deepseek'], ['hermes:team', 'hermes'],
    ]) {
      expect(render({ agent: { ...agent, id } })).toContain(`data-agent-accent="${accent}"`);
    }
    expect(render({})).not.toContain('data-agent-accent=');
  });

  it('把 Codex 和 Z Code 的启动放在重置区，Codex 无读数时仍可启动', () => {
    for (const tool of [agent, zcode]) {
      const html = render({ agent: tool });
      const resetPanel = html.match(/<section[^>]+aria-labelledby="agent-reset-title"[^>]*>[\s\S]*?<\/section>/)?.[0];
      expectLaunchIcon(resetPanel, tool.name, `agent-icon--${tool.id}`);
      if (tool.id === 'codex') expect(resetPanel).toContain('暂未获取重置资格');
    }
  });

  it('为另四种工具渲染有卡片背景的右栏启动按钮，未启用资讯源时默认隐藏动态区', () => {
    for (const [id, toolId, label, iconClass] of [
      ['claude-code', undefined, 'Claude Code', 'agent-icon--claude'],
      ['deepseek-harness:account', 'deepseek-harness', 'DeepSeek Harness', 'agent-icon--deepseek'],
      ['hermes:team', 'hermes', 'Hermes', 'agent-icon--hermes'],
      ['antigravity', undefined, 'Antigravity', 'agent-icon--antigravity'],
    ] as const) {
      const html = render({ agent: { ...agent, id, toolId, name: '来源名称', health: 'auth-required' } });
      expect(html).not.toContain('id="agent-news-title">Agent 动态');
      expect(html).toContain('class="agent-launch agent-launch--rail agent-detail__panel"');
      expectLaunchIcon(html, label, iconClass);
    }
    expect(render({ agent: { ...agent, id: 'quota:custom', name: '自定义额度' } })).not.toContain('aria-label="启动 ');
    expect(render({ agent, removed: true })).not.toContain('aria-label="启动 ');
  });

  it('renders 90 blank Token cells for an Agent without a local Token meter', () => {
    const html = render({ agent: { ...agent, id: 'hermes:team', name: 'Hermes', toolId: 'hermes' } });
    expect(html).toContain('近 90 天 Token 消耗点阵热力图');
    expect(html.match(/<li data-level="0"/g)).toHaveLength(90);
    expect(html.match(/class="token-heatmap__days"/g)).toHaveLength(1);
  });

  it('lights up today in the 90-day heatmap from snapshot history when no local Token meter applies', () => {
    const claude: AgentSnapshot = { ...agent, id: 'claude-code', name: 'Claude Code', primary: weekly };
    const html = render({
      agent: claude,
      historyPoints: [
        { fetchedAt: '2026-11-19T08:00:00.000Z', primary: { ...weekly, ratio: 0.9, remaining: 90 }, source: 'api', tokenPeriod: null },
        { fetchedAt: '2026-11-19T09:30:00.000Z', primary: { ...weekly, ratio: 0.72, remaining: 72 }, source: 'api', tokenPeriod: null },
      ],
    });
    expect(html).toContain('近 90 天 用量 消耗点阵热力图');
    expect(html).toContain('data-level="4" title="2026-11-19 · 最高"');
    expect(html.match(/<li data-level="0"/g)).toHaveLength(89);
  });

  it('renders WorkBuddy credit bars and the 90-day credit heatmap from the same observed increments', () => {
    const reading = { used: 301.25, source: 'provider' as const, scope: 'a'.repeat(64), counter: 'b'.repeat(64) };
    const workbuddy: AgentSnapshot = { ...agent, id: 'workbuddy', name: 'WorkBuddy', creditUsage: reading,
      primary: { ...weekly, remaining: 501, limit: 1000, unit: 'point' } };
    const html = render({ agent: workbuddy, historyPoints: [
      { fetchedAt: '2026-11-16T15:00:00Z', primary: workbuddy.primary, source: 'api', tokenPeriod: null, creditUsage: reading },
      { fetchedAt: '2026-11-16T17:00:00Z', primary: workbuddy.primary, source: 'api', tokenPeriod: null,
        creditUsage: { ...reading, used: 700 } },
      { fetchedAt: '2026-11-16T18:00:00Z', primary: workbuddy.primary, source: 'api', tokenPeriod: null,
        creditUsage: { ...reading, used: 709.75 } },
      { fetchedAt: '2026-11-16T19:00:00Z', primary: workbuddy.primary, source: 'api', tokenPeriod: null,
        creditUsage: { ...reading, used: 1200, counter: 'c'.repeat(64) } },
      { fetchedAt: '2026-11-17T18:00:00Z', primary: workbuddy.primary, source: 'api', tokenPeriod: null,
        creditUsage: { ...reading, used: 450, source: 'local', scope: 'd'.repeat(64) } },
    ] });
    expect(html).toContain('近 7 天积分消耗');
    expect(html).toContain('近 90 天 积分 消耗点阵热力图');
    expect(html).toContain('2026-11-17：已记录 9.75 积分');
    expect(html).toContain('2026-11-17 · 最高');
    expect(html.match(/<li data-level="0"/g)).toHaveLength(89);
    expect(html).not.toContain('近 90 天 Token');
  });

  it('shows a WorkBuddy reward of 0/1 or 1/1 only for a checked status from today', () => {
    const workbuddy = { ...agent, id: 'workbuddy', name: 'WorkBuddy' };
    const rewardPanel = render({ agent: { ...workbuddy, health: 'auth-required' } })
      .match(/<section[^>]+aria-labelledby="agent-daily-credit-title"[^>]*>[\s\S]*?<\/section>/)?.[0];
    expectLaunchIcon(rewardPanel, 'WorkBuddy', 'agent-icon--workbuddy');
    for (const claimed of [true, false]) {
      const html = render({ agent: { ...workbuddy, workbuddyDailyReward: { amount: 100, claimed, checkedAt: agent.fetchedAt } } });
      expect(html).toContain('每日 100 积分领取');
      expect(html).toContain(claimed ? '<strong>1/1</strong>' : '<strong>0/1</strong>');
    }
    const stale = render({ agent: { ...workbuddy, workbuddyDailyReward: {
      amount: 100, claimed: true, checkedAt: '2026-11-18T15:59:00Z',
    } } });
    expect(stale).toContain('待同步');
    expect(stale).not.toContain('<strong>1/1</strong>');
    expect(render({ agent })).not.toContain('agent-daily-credit-title');
  });

  it('shows auth and offline errors in the top status bar instead of an extra notice banner', () => {
    const authHtml = render({ agent, errors: [
      { agentId: 'codex', code: 'provider-auth-required', message: '凭据失效' },
    ] });
    const authHeader = authHtml.match(/<header\b[\s\S]*?<\/header>/)?.[0];
    expect(authHtml.match(/<article\b/g)).toHaveLength(1);
    expect(authHeader).toContain('需登录');
    expect(authHeader).toContain('title="凭据失效"');
    expect(authHtml).not.toContain('agent-stage__notice');

    const offlineHtml = render({ agent, errors: [
      { agentId: 'codex', code: 'provider-unreachable', message: '连接失败' },
    ] });
    const offlineHeader = offlineHtml.match(/<header\b[\s\S]*?<\/header>/)?.[0];
    expect(offlineHeader).toContain('离线');
    expect(offlineHeader).toContain('title="连接失败"');
    expect(offlineHtml).not.toContain('agent-stage__notice');

    const connHtml = render({ agent, connectionError: '连接失败' });
    const connHeader = connHtml.match(/<header\b[\s\S]*?<\/header>/)?.[0];
    expect(connHeader).toContain('CORE 离线');
    expect(connHtml).not.toContain('agent-stage__notice');
  });

  it('renders a missing state and can mark a retained agent as removed', () => {
    const html = render({});
    expect(html).toContain('该 agent 当前不在快照中');
    expect(html).not.toContain('<article');
    expect(render({ agent, removed: true })).toContain('已从快照移除');
  });

  it('keeps the target frame but delays the pod during flight', () => {
    const html = render({ agent, live: false });
    expect(html).toContain('agent-stage__frame');
    expect(html).not.toContain('<article');
    expect(html).not.toContain('agent-detail__hero');
  });

  it('renders one hero and uses the primary quota window and unexpired reset cards', () => {
    const html = render({ agent: zcode });
    expect(html.match(/<article\b/g)).toHaveLength(1);
    expect(html).toContain('数据可信度');
    expect(html).toContain('周期与回血');
    expect(html).not.toContain('副指标');
    expect(html).toContain('查看重置卡到期时间');
    expect(html).toContain('5 小时重置卡</dt><dd>1 次');
    expect(html).toContain('每周重置卡</dt><dd>0 次');
    expect(html).toContain('回血时间</th><td><time class="period-table__date" dateTime="2026-11-21T10:00:00.000Z"');
    expect(html).not.toContain('2026-11-18T10:00:00.000Z');
    expect(html).not.toContain('关键读数');
    expect(html.match(/<th scope="col">周额度<\/th>/g)).toHaveLength(1);
  });

  it('shows the confirmed weekly quota and its own recovery time alongside a five-hour window', () => {
    const primary = { ...weekly, window: { kind: 'fiveHour' as const, startsAt: null, durationMs: 18_000_000 },
      resetsAt: '2026-11-19T13:00:00.000Z', ratio: 0.41 };
    const html = render({ agent: { ...agent, primary, secondary: weekly } });
    expect(html).toContain('<th scope="col">5 小时窗口</th><th scope="col">周额度</th>');
    expect(html).toContain('剩余额度</th><td><strong>41%</strong></td><td><strong>72%</strong>');
    expect(html).toContain('窗口长度</th><td>5 小时</td><td>7 天</td>');
    const recovery = html.split('回血时间</th>')[1]?.split('</tr>')[0];
    expect(recovery).toMatch(/dateTime="2026-11-19T13:00:00.000Z".*dateTime="2026-11-21T10:00:00.000Z"/);
  });

  it('withholds the previous week’s percentage after rollover even with a fresh snapshot', () => {
    const html = render({ agent: { ...agent, secondary: { ...weekly, resetsAt: new Date(now).toISOString() } } });
    const table = html.split('<table class="period-table"')[1]?.split('</table>')[0];
    expect(table).toContain('剩余额度</th><td><strong>待更新</strong>');
    expect(table).toContain('等待同步新周期');
    expect(table).not.toContain('72%');
    expect(html).not.toContain('id="agent-period-title">刷新时间');
  });

  it('does not infer amounts from missing or expired reset and window readings', () => {
    const html = render({ agent: { ...zcode, fetchedAt: '2026-11-18T10:00:00.000Z' } });
    expect(html).toContain('data-detail-tone="danger"');
    expect(html).toContain('数据过期');
    expect(html).toContain('5 小时重置卡</dt><dd>—');
    expect(html).toContain('回血时间</th><td>—');
    expect(html).not.toContain('每周重置卡</dt><dd>0 次');
    const unsupported = render({ agent });
    expect(unsupported).toContain('id="agent-period-title">刷新时间');
    expect(unsupported).toContain(`最近更新</dt><dd><time dateTime="${agent.fetchedAt}"`);
    expect(unsupported).toContain('暂未获取重置资格');
    expect(unsupported).not.toContain('剩余次数');
  });

  it('waits for a reading when a placeholder has neither a quota window nor a recovery time', () => {
    const html = render({ agent: { ...agent, hasReading: false, health: 'no-data',
      primary: { ...weekly, resetsAt: null, window: { kind: 'fiveHour', durationMs: null, startsAt: null } },
    } });
    expect(html).toContain('id="agent-period-title">刷新时间');
    expect(html).toContain('最近更新</dt><dd>等待读数');
  });

  it('keeps the offline status while withholding last-good values in the hero', () => {
    const html = render({ agent: { ...zcode, health: 'unreachable' } });
    expect(html).toContain('data-detail-tone="danger"');
    expect(html).toContain('离线');
    expect(html).toContain('agent-pod--no-data');
    expect(html).not.toContain('剩余 72');
    expect(html).not.toContain('5 小时重置卡</dt><dd>1 次');
  });

  it('waits to confirm a remaining reset count after the earliest card expires', () => {
    const html = render({ agent: { ...agent, reset: { count: 3, usable: true, expiresAt: '2026-11-19T09:59:00.000Z' } } });
    expect(html).toContain('等待刷新后确认剩余次数');
    expect(html).toContain('当前资格</dt><dd>暂不可读');
    expect(html).not.toContain('3 次');
  });

  it('labels a confirmed zero balance without confusing it with zero recorded usage', () => {
    const balance = render({ agent: { ...agent, primary: { kind: 'absolute', value: 0, unit: 'usd', threshold: null } } });
    const spent = render({ agent: { ...agent, primary: { kind: 'absolute', value: 0, unit: 'point', threshold: null } } });
    expect(balance).toContain('余额为零');
    expect(balance).toContain('data-detail-tone="danger"');
    expect(spent).not.toContain('余额为零');
  });

  it('distinguishes demo and preserves unknown window kinds and provider freshness intervals', () => {
    const demo = render({ agent: { ...zcode, source: 'mock' } });
    expect(demo).toContain('DEMO · 演示');
    expect(demo).toContain('data-detail-tone="muted"');
    expect(demo).toContain('暂未获取重置资格');
    expect(demo).not.toContain('查看重置卡到期时间');

    const transport = render({ agent: { ...agent, id: 'workbuddy', fetchedAt: '2026-11-19T03:00:00.000Z',
      refreshIntervalSec: 86400, primary: { ...weekly, window: { kind: 'custom', durationMs: null, startsAt: null } },
    } });
    expect(transport).toContain('窗口周期未确认');
    expect(transport).toContain('data-detail-tone="ok"');
    expect(transport.split('id="agent-trust-title">')[1]?.split('</section>')[0]).not.toContain('agent-detail__badge');
    expect(transport).toContain('积分查询周期</dt><dd>1 天');
  });

  it('keeps MCP distinct from a local baseline and does not assume a Codex week', () => {
    const credits = render({ agent: { ...agent, id: 'workbuddy',
      degraded: 'MCP · 配置服务（基线收于本机记录）' } });
    expect(credits).toContain('来源</dt><dd>MCP');
    expect(credits).not.toContain('来源</dt><dd>本机记录');
    const fallback = render({ agent: { ...agent,
      primary: { ...weekly, window: { kind: 'weekly', durationMs: null, startsAt: null } } } });
    expect(fallback).toContain('<th scope="col">窗口周期未确认</th>');
  });

  it('keeps labeled credentials and upstream identifiers out of detail notes', () => {
    const message = '连接失败 Authorization: Basic test-private-value；Cookie: a=test-one; b=test-two';
    const html = render({ agent: { ...agent, name: 'personal@example.test', toolId: 'hermes',
      providerName: 'authorization: test-provider', degraded: message, burnNote: message },
      errors: [{ agentId: agent.id, code: 'unreachable', message },
        { agentId: agent.id, code: 'provider-error', message: '{"account":"test-account","token":"test-token"}' },
        { agentId: agent.id, code: 'provider-no-data', message: 'MCP 服务「dev@example.test」未定义' }] });
    expect(html).toContain('连接失败');
    for (const privateText of ['test-private-value', 'test-one', 'test-two', 'test-account', 'test-token',
      'dev@example.test', 'personal@example.test', 'test-provider']) {
      expect(html).not.toContain(privateText);
    }
  });
});

it('keeps seven date slots on every detail page even without usable readings', () => {
  for (const current of [agent, zcode, { ...agent, id: 'workbuddy' }, { ...agent, id: 'tool:1', toolId: 'hermes' },
    { ...agent, id: 'quota:1', toolId: 'custom-quota' }, { ...agent, source: 'mock' as const }]) {
    const html = render({ agent: current });
    expect(html.match(/class="usage-panel__col"/g), current.id).toHaveLength(7);
  }
});
