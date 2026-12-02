import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AgentSnapshot, HistoryPoint } from '../../../core/types';
import { CreditsPanel } from './CreditsPanel';

// 本地时间「今天 20:00」，与按自然日分桶保持一致。
const now = new Date(2026, 10, 15, 20, 0, 0).getTime();

const agent: AgentSnapshot = {
  id: 'workbuddy', name: 'WorkBuddy', health: 'ok', source: 'api',
  primary: { kind: 'absolute', value: 9.32, unit: 'point', threshold: 5000 },
  secondary: null, burn: null, reset: null,
  fetchedAt: new Date(now).toISOString(),
  refreshIntervalSec: 18000,
};

const at = (hoursAgo: number) => now - hoursAgo * 3_600_000;

const point = (ms: number, value: number, threshold: number | null): HistoryPoint => ({
  fetchedAt: new Date(ms).toISOString(),
  primary: { kind: 'absolute', value, unit: 'point', threshold },
  source: 'api', tokenPeriod: null,
});

const render = (historyPoints: HistoryPoint[]) =>
  renderToStaticMarkup(createElement(CreditsPanel, { agent, now, historyPoints }));

const weeklyTotal = (html: string) =>
  html.match(/<span>近 7 天<\/span><strong>([^<]*)<\/strong>/)?.[1] ?? '';

describe('已用积分按天汇总（口径一致性）', () => {
  it('跨口径跳变与计数清零回补不计入增量', () => {
    const html = render([
      point(at(10), 1242.88, null),
      point(at(9), 2012.15, 6903),  // threshold 变化：旧算法会算 +769.27
      point(at(8), 0, 5000),        // 计数清零且口径变化
      point(at(7), 2012.15, 7003),  // 回补：旧算法会算 +2012.15
      point(at(6), 2012.15, 7003),  // 同口径持平
    ]);
    expect(html).toContain('近 7 天');
    expect(html).not.toContain('usage-panel__bar');
    expect(html).not.toContain('769');
    expect(html).not.toContain('2012');
  });

  it('同口径内的正向增量正常累计', () => {
    const html = render([
      point(at(6), 1.43, 5000),
      point(at(5), 2.59, 5000),
      point(at(4), 5.7, 5000),
      point(at(3), 9.32, 5000),
    ]);
    expect(html).toContain('usage-panel__bar');
    expect(weeklyTotal(html)).toBe('7.9');
  });

  it('同口径内计数回落不产生负消耗，回落点作为新段起点', () => {
    const html = render([
      point(at(6), 5, 5000),
      point(at(5), 2, 5000),
      point(at(4), 8, 5000),
    ]);
    expect(html).toContain('usage-panel__bar');
    expect(weeklyTotal(html)).toBe('6');
  });
});
