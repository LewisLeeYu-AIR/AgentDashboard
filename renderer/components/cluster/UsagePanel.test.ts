import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { buildMockSnapshot } from '../../../core/providers/mock';
import type { HistoryPoint, Metric } from '../../../core/types';
import { UsagePanel } from './UsagePanel';

// 用本地时间构造「今天 20:00」，使按自然日分桶与运行时区无关。
const now = new Date(2026, 10, 6, 20, 0, 0).getTime();
const agent = { ...buildMockSnapshot('codex', 'normal', now), source: 'api' as const };

const point = (ms: number, primary: Metric = agent.primary, tokenPeriod: HistoryPoint['tokenPeriod'] = null): HistoryPoint => ({
  fetchedAt: new Date(ms).toISOString(), primary, source: 'api', tokenPeriod,
});

const ratio = (remaining: number): Metric => ({
  kind: 'ratio', ratio: remaining / 100, remaining, limit: 100, unit: 'msg',
  resetsAt: null, window: { kind: 'fiveHour', durationMs: 18_000_000, startsAt: null },
});

const render = (historyPoints: HistoryPoint[], props: Partial<Parameters<typeof UsagePanel>[0]> = {}) =>
  renderToStaticMarkup(createElement(UsagePanel, {
    agent, now, freshness: 'fresh', historyPoints, ...props,
  }));

const day = (ms: number) => now - ms;

describe('一周用量条形图（真实历史按天汇总）', () => {
  it('无记录时显示空态，不生成演示图形', () => {
    const html = render([]);
    expect(html).toContain('一周用量');
    expect(html).toContain('暂无历史记录');
    expect(html).toContain('产生用量后自动积累');
    expect(html).not.toContain('usage-panel__bar');
    expect(html).not.toContain('<polyline');
    expect(html).not.toContain('DEMO');
  });

  it('仅一条真实记录时明确显示积累状态', () => {
    const html = render([point(day(3_600_000))]);
    expect(html).toContain('已记录 1 条真实读数');
    expect(html).toContain('产生用量后自动更新');
    expect(html).not.toContain('usage-panel__bar');
  });

  it('按自然日汇总消耗增量，画 7 根柱且只有有数据的天有柱', () => {
    const html = render([
      point(day(26 * 3_600_000), ratio(80)),
      point(day(25 * 3_600_000), ratio(60)),
      point(day(3 * 3_600_000), ratio(60)),
      point(day(2 * 3_600_000), ratio(50)),
      point(day(1 * 3_600_000), ratio(30)),
    ]);
    expect(html.match(/class="usage-panel__col/g)).toHaveLength(7);
    expect(html.match(/class="usage-panel__bar"/g)).toHaveLength(2);
    expect(html).toContain('>20<');
    expect(html).toContain('>30<');
    expect(html).toContain('单位 条');
    expect(html).toContain('5 条记录');
    expect(html).toContain('2 天有记录');
    expect(html).toContain('无数据日期留空');
    expect(html).not.toContain('<polyline');
  });

  it('读数始终不变时不画柱，也不编造数值', () => {
    const html = render([
      point(day(3 * 3_600_000), ratio(70)),
      point(day(2 * 3_600_000), ratio(70)),
      point(day(1 * 3_600_000), ratio(70)),
    ]);
    expect(html).toContain('近 7 天读数无变化');
    expect(html).not.toContain('usage-panel__bar');
  });

  it('不会把另一种指标前后的读数跨段混在一起', () => {
    const html = render([
      point(day(3 * 3_600_000), ratio(80)),
      point(day(2 * 3_600_000), { kind: 'absolute', value: 12, unit: 'usd', threshold: null }),
      point(day(1 * 3_600_000), ratio(30)),
    ]);
    expect(html).toContain('已记录 1 条真实读数');
    expect(html).not.toContain('usage-panel__bar');
  });

  it('Token 周期切换后不混入旧口径的主指标', () => {
    const tokenPrimary: Metric = { kind: 'counter', value: 100, unit: 'token', period: 'day', periodStart: null };
    const tokenAgent = { ...agent, primary: tokenPrimary, burn: null };
    const counter = (value: number, period: 'day' | 'week'): Metric => ({
      kind: 'counter', value, unit: 'token', period, periodStart: null,
    });
    const html = render([
      point(day(3 * 3_600_000), counter(999, 'week'), 'week'),
      point(day(2 * 3_600_000), counter(10, 'day'), 'day'),
      point(day(1 * 3_600_000), counter(40, 'day'), 'day'),
    ], { agent: tokenAgent });
    expect(html).toContain('2 条记录');
    expect(html).toContain('单位 tok');
    expect(html).toContain('>30<');
    expect(html).not.toContain('>999<');
  });

  it('陈旧 / 异常状态保留最后同步时间与数据源说明，不画柱状图', () => {
    const stale = render([point(day(3_600_000)), point(now)], { freshness: 'stale' });
    expect(stale).toContain('LAST SYNC');
    expect(stale).toContain('数据源无新事件，产生用量后自动更新');
    expect(stale).not.toContain('请刷新同步');
    expect(stale).not.toContain('usage-panel__bar');

    const offline = render([], { agent: { ...agent, health: 'auth-required' } });
    expect(offline).toContain('LAST SYNC');
    expect(offline).not.toContain('usage-panel__bar');
  });

  it('历史接口失败时显示原因，不显示假图', () => {
    const html = render([], { historyError: '历史记录暂不可用' });
    expect(html).toContain('历史记录暂不可用');
    expect(html).not.toContain('usage-panel__bar');
  });
});
