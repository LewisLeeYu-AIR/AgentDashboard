import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { AgentPod } from './AgentPod';
import { buildMockSnapshot } from '../../../core/providers/mock';
import type { AgentSnapshot, RatioMetric } from '../../../core/types';
import type { TokenReport, TokenSummary } from '../../../core/token-meter/types';

const now = Date.parse('2026-11-06T08:00:00Z');
const range = { from: '2026-11-01T16:00:00Z', to: '2026-11-06T08:00:01Z', timeZone: 'Asia/Shanghai' };
function summary(agentId: string, providerId: string, totalTokens: number | null): TokenSummary {
  return { scope: { agentId, providerId, accountRef: null, planRef: null, modelId: 'model', reasoningEffort: null,
    serviceTier: null, isolationKey: null }, range, reported: { inputTokens: null, outputTokens: null,
    cachedInputTokens: null, cacheWriteTokens: null, reasoningOutputTokens: null, totalTokens },
  method: 'reported', coverage: 'partial', records: 1, unknownUsageRecords: totalTokens === null ? 1 : 0,
  issues: [], daily: [], unallocatedTokens: 0, calculatedQuota: null, estimatedTokens: null };
}
const report = (summaries: TokenSummary[]): TokenReport => ({ summaries, range, coverage: 'partial',
  coverageLabel: '本机', syncedAt: range.to, issues: [] });
const rightLcd = (html: string) => html.match(/class="lcd__segment lcd__segment--right"[^>]*>(.*?)<\/div>/s)?.[1];

it.each([false, true])('omits the weekly quota badge from the instrument status row (detail=%s)', detailLayout => {
  const agent: AgentSnapshot = { ...buildMockSnapshot('codex', 'normal', now), source: 'api' };
  const weekly: RatioMetric = { kind: 'ratio', unit: 'pct', ratio: .42, remaining: null, limit: null,
    resetsAt: null, window: { kind: 'weekly', durationMs: 604_800_000, startsAt: null } };
  const render = (patch: Partial<AgentSnapshot>) => renderToStaticMarkup(createElement(AgentPod, {
    agent: { ...agent, secondary: null, ...patch }, detailLayout, now, selfTesting: false, bootPhase: 'done',
  }));
  expect(render({ secondary: weekly })).not.toContain('周额度');
  expect(render({ primary: weekly })).not.toContain('周额度');
});

it('Codex 异常记录不再令右侧已有 Token 小计显示为横线', () => {
  const valid = summary('codex', 'openai', 5900);
  const invalid = { ...summary('codex', 'openai', null), scope: { ...valid.scope, reasoningEffort: 'low' },
    issues: [{ code: 'inconsistent-total', count: 1 }] };
  const tokens = report([valid, invalid]);
  const html = renderToStaticMarkup(createElement(AgentPod, {
    agent: { ...buildMockSnapshot('codex', 'normal', now), source: 'api' }, now, bootPhase: 'done', selfTesting: false,
    tokenCounterPeriod: 'auto', tokens, periodTokens: { period: 'auto', codex: tokens, zcode: null },
  }));
  expect(rightLcd(html)).toContain('>5.9<');
  expect(rightLcd(html)).not.toContain('>—<');
  expect(html).toContain('1 条记录用量未知');
});

it('ZCode 自动选择当前周期有记录的套餐，让 LCD 和下方选中主体一致', () => {
  const old = summary('zcode', 'old-plan', 5000), current = summary('zcode', 'current-plan', 9000);
  const html = renderToStaticMarkup(createElement(AgentPod, {
    agent: { ...buildMockSnapshot('zcode', 'normal', now), source: 'api' }, now, bootPhase: 'done', selfTesting: false,
    tokenCounterPeriod: 'auto', tokens: report([old, current]),
    periodTokens: { period: 'auto', codex: null, zcode: report([current]) },
  }));
  expect(rightLcd(html)).toContain('>9.0<');
  expect(rightLcd(html)).not.toContain('>—<');
  expect(html).toMatch(/<option[^>]*selected=""[^>]*>current-plan/);
});

it.each([true, false])('renders one primary dial with no secondary controls (detailLayout=%s)', detailLayout => {
  const agent = buildMockSnapshot('codex', 'normal', now);
  const html = renderToStaticMarkup(createElement(AgentPod, { agent, now, bootPhase: 'done', selfTesting: false, detailLayout }));
  expect(html).toContain('5H 剩余');
  expect(html).not.toMatch(/dial-toggle|dial-basis|fuel-gauge|side-readout/);
});
