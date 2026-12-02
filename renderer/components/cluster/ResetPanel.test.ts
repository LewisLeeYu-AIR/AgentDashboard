import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { buildMockSnapshot } from '../../../core/providers/mock';
import { ResetPanel } from './ResetPanel';
import { Annunciator } from './Annunciator';
import type { AgentSnapshot } from '../../../core/types';

const now = Date.parse('2026-11-09T08:00:00Z');
const agent: AgentSnapshot = { ...buildMockSnapshot('zcode', 'normal', now), source: 'api', reset: null,
  resetStatus: { health: 'ok', fiveHourExpiresAt: [], weeklyExpiresAt: Array(3).fill('2026-12-22T00:00:00Z'), fetchedAt: new Date(now).toISOString() } };
const render = (value = agent, at = now) => renderToStaticMarkup(createElement(ResetPanel, { agent: value, now: at }));
describe('重置次数展示', () => {
  it('按窗口显示 0 / 3 次和到期日，重置灯能显示每周权益', () => {
    const html = render();
    expect(html).toContain('5 小时 <strong>0</strong> 次');
    expect(html).toContain('每周 <strong>3</strong> 次');
    expect(html).toContain('2026-12-22');
    expect(renderToStaticMarkup(createElement(Annunciator, { agent, now, freshness: 'fresh', selfTesting: false }))).toContain('每周重置 3 次');
  });
  it('失败、未同步与陈旧显示未知；不会伪造零次', () => {
    for (const value of [{ ...agent, resetStatus: undefined }, { ...agent, resetStatus: { ...agent.resetStatus!, health: 'unreachable' as const,
      weeklyExpiresAt: null, fiveHourExpiresAt: null, note: '查询失败' } }]) {
      expect(render(value)).toContain('<strong>—</strong>'); expect(render(value)).not.toContain('<strong>0</strong>');
    }
    expect(render(agent, now + 300_001)).toContain('数据陈旧');
  });
  it('卡片到期后本地立即排除；其他 agent 和演示数据不显示', () => {
    const expired = { ...agent, resetStatus: { ...agent.resetStatus!, weeklyExpiresAt: [new Date(now).toISOString()] } };
    expect(render(expired)).toContain('每周 <strong>0</strong> 次');
    expect(render({ ...agent, id: 'codex' })).toBe('');
    expect(render({ ...agent, source: 'mock' })).toBe('');
  });
});
