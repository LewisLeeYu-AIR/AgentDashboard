import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { TokenPanel } from './TokenPanel';
import { TokenHeatmap } from './TokenHeatmap';
import { tokenGroups } from '../../../core/token-meter/presentation';
import type { TokenReport, TokenSummary } from '../../../core/token-meter/types';

const summary: TokenSummary = {
  scope: { agentId: 'zcode', providerId: 'plan-a', planRef: 'plan-a', accountRef: null, modelId: 'model',
    reasoningEffort: null, serviceTier: null, isolationKey: null },
  range: { from: '2026-11-01T00:00:00Z', to: '2026-11-07T00:00:00Z', timeZone: 'UTC' },
  reported: { inputTokens: 5000, outputTokens: 900, cachedInputTokens: 1500, totalTokens: 5900,
    cacheWriteTokens: 0, reasoningOutputTokens: null },
  method: 'reported', coverage: 'partial', records: 1, unknownUsageRecords: 1, issues: [],
  daily: [{ date: '2026-11-05', tokens: null, coverage: 'unknown' }, { date: '2026-11-06', tokens: 5900, coverage: 'partial' }],
  unallocatedTokens: 0, calculatedQuota: null, estimatedTokens: null,
};
const report: TokenReport = { summaries: [summary], range: summary.range, syncedAt: null,
  coverage: 'partial', coverageLabel: '本机', issues: [] };
it('按账本显示 Token，每日未知留空，明示覆盖范围及缺失请求', () => {
  const html = renderToStaticMarkup(createElement(TokenPanel, { agentId: 'zcode', report }));
  expect(html).toContain('近 7 天 Token');
  expect(html).toContain('title="5900"');
  expect(html).toContain('1 条记录用量未知');
  expect(html).toContain('不代表完整账户用量');
  expect(html.match(/class="usage-panel__bar"/g)).toHaveLength(1);
  expect(html).toContain('暂无可定位的用量记录');
});
it('多套餐通过选择器单独展示，不合计；错误独立显示', () => {
  const html = renderToStaticMarkup(createElement(TokenPanel, { agentId: 'zcode', report: { ...report,
    summaries: [summary, { ...summary, scope: { ...summary.scope, providerId: 'plan-b', planRef: 'plan-b' } }] }, error: 'Token 记录暂不可用' }));
  expect(html).toContain('<select');
  expect(html).toContain('plan-b');
  expect(html).not.toContain('11800');
  expect(html).toContain('Token 记录暂不可用');
});
it('尚无记录不显示零用量或演示柱', () => {
  const html = renderToStaticMarkup(createElement(TokenPanel, { agentId: 'codex', report: { ...report, summaries: [], coverage: 'warming' } }));
  expect(html).toContain('正在回填');
  expect(html).not.toContain('usage-panel__bar');
});

it('详情柱状图新增副标，保留原用量文字与精确读数', () => {
  const props = { agentId: 'zcode', report };
  const before = renderToStaticMarkup(createElement(TokenPanel, props));
  const after = renderToStaticMarkup(createElement(TokenPanel, { ...props, showPrecision: true }));
  expect(after.replace(/<span class="token-chart__subtitle[^>]*>精确用量 · 近 7 天<\/span>/, '')).toBe(before);
  expect(after).toContain(`已报告 ${(5900).toLocaleString()} Token`);
});

it('点阵仅显示选中主体的 90 天真实用量，区分缺记录和零用量', () => {
  const first: TokenSummary = { ...summary, daily: [
    { date: '2026-08-08', tokens: 80000, coverage: 'partial' },
    { date: '2026-08-09', tokens: 100, coverage: 'partial' },
    { date: '2026-10-08', tokens: 0, coverage: 'partial' },
    { date: '2026-10-10', tokens: null, coverage: 'unknown' },
    ...summary.daily,
  ] };
  const other: TokenSummary = { ...summary, scope: { ...summary.scope, planRef: 'plan-b' },
    daily: [{ date: '2026-10-09', tokens: 30000, coverage: 'partial' }] };
  const history = { ...report, range: { ...report.range, from: '2026-08-09T00:00:00Z' }, summaries: [first, other] };
  const now = Date.parse(history.range.to);
  const [a, b] = tokenGroups(history, 'zcode');
  const render = (scopeKey: string) => renderToStaticMarkup(createElement(TokenHeatmap,
    { agentId: 'zcode', report: history, now, scopeKey }));
  const html = render(a.key);
  expect(html.match(/<li /g)).toHaveLength(90);
  expect(html).toContain('data-level="2" title="2026-08-09 · 中等"');
  expect(html).toContain('data-level="1" title="2026-10-08 · 较低"');
  expect(html).toContain('data-level="0" title="2026-10-09 · 无记录"');
  expect(html).toContain('data-level="0" title="2026-10-10 · 无记录"');
  expect(html).toContain('data-level="4" title="2026-11-06 · 最高"');
  expect(html).not.toContain('2026-08-08');
  expect(html).not.toContain((5900).toLocaleString());
  expect(render(b.key)).toContain('data-level="4" title="2026-10-09 · 最高"');
  expect(render('missing-scope').match(/<li data-level="0"/g)).toHaveLength(90);
  expect(render('').match(/<li data-level="0"/g)).toHaveLength(90);
});
