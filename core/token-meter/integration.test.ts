import { describe, expect, it, vi } from 'vitest';
import { buildMockSnapshot } from '../providers/mock.js';
import { periodRange } from './periods.js';
import { attachTokenBurn } from './integration.js';
import { isTokenReport, selectedTokenBurn, selectTokenGroup, tokenGroups } from './presentation.js';
import { emptyTokens, scope } from './values.js';
import type { TokenMeter, TokenReport, TokenSummary } from './types.js';

export const now = Date.parse('2026-11-06T08:00:00Z');
export const summary = (providerId = 'plan-a', agentId = 'zcode'): TokenSummary => ({
  scope: scope(agentId, providerId), range: periodRange('last-7-days', now),
  reported: { ...emptyTokens(), totalTokens: 5900 }, method: 'reported', coverage: 'partial', records: 1,
  unknownUsageRecords: 0, issues: [], daily: [{ date: '2026-11-06', tokens: 5900, coverage: 'partial' }],
  unallocatedTokens: 0, calculatedQuota: null, estimatedTokens: null,
});
export const report = (summaries = [summary()]): TokenReport => ({ summaries, range: periodRange('last-7-days', now),
  coverage: 'partial', coverageLabel: '本机', syncedAt: new Date(now).toISOString(), issues: [] });

describe('计量与额度连接', () => {
  it('ZCode 滚动窗口与 Codex 自然周分别查询；未知 Codex 窗口不猜测', async () => {
    const meter: TokenMeter = { sync: vi.fn(), query: vi.fn(async ({ agentId }, range) => ({
      ...report([summary('plan-a', agentId)]), range,
    })) };
    const zcode = { ...buildMockSnapshot('zcode', 'normal', now), source: 'api' as const };
    const codex = { ...buildMockSnapshot('codex', 'normal', now), source: 'api' as const };
    expect((await attachTokenBurn(zcode, meter, 'auto', now)).burn).toMatchObject({ value: 5900, period: 'window', periodStart: '2026-11-06T03:00:00.000Z' });
    expect((await attachTokenBurn(codex, meter, 'auto', now)).burn?.period).toBe('week');
    expect((await attachTokenBurn(codex, meter, 'window', now)).burn).toBeNull();
    expect((await attachTokenBurn(codex, meter, 'day', now)).burn?.period).toBe('day');
  });
  it('多个套餐不合计到 burn；mock 不混入真实 Token；未完成回填保留未知', async () => {
    const meter: TokenMeter = { sync: vi.fn(), query: vi.fn(async () => report([summary(), summary('plan-b')])) };
    const agent = { ...buildMockSnapshot('zcode', 'normal', now), source: 'api' as const };
    expect((await attachTokenBurn(agent, meter, 'day', now)).burn).toBeNull();
    const mock = buildMockSnapshot('zcode', 'normal', now);
    expect(await attachTokenBurn(mock, meter, 'day', now)).toBe(mock);
    meter.query = async () => ({ ...report(), coverage: 'warming' });
    expect((await attachTokenBurn(agent, meter, 'day', now)).burn).toBeNull();
  });
  it('共享展示契约按主体分组，未知分项不填零，非法响应被拒绝', () => {
    const r = report([summary(), { ...summary(), scope: { ...summary().scope, modelId: 'another' } }, summary('plan-b')]);
    expect(isTokenReport(r)).toBe(true);
    expect(tokenGroups(r, 'zcode').map((g) => g.reported.totalTokens)).toEqual([11800, 5900]);
    expect(tokenGroups(r, 'zcode')[0].reported.inputTokens).toBeNull();
    expect(isTokenReport({ ...r, summaries: [{ ...summary(), reported: { totalTokens: -1 } }] })).toBe(false);
  });
  it('LCD 随用户选定的套餐与周期计量，不复用旧周期或另一套餐数字', () => {
    const a = summary(), b = { ...summary('plan-b'), reported: { ...summary().reported, totalTokens: 9000 } };
    const r = report([a, b]);
    const groups = tokenGroups(r, 'zcode');
    expect(selectedTokenBurn('zcode', groups[1].key, 'day', { period: 'day', zcode: r, codex: null })?.value).toBe(9000);
    expect(selectedTokenBurn('zcode', groups[1].key, 'week', { period: 'day', zcode: r, codex: null })).toBeNull();
    expect(selectedTokenBurn('zcode', 'missing-scope', 'day', { period: 'day', zcode: r, codex: null })).toBeNull();
  });
  it('异常行已经隔离时，LCD 仍显示同一主体的有效小计', () => {
    const good = summary('openai', 'codex');
    const unknown = { ...summary('openai', 'codex'), scope: { ...good.scope, reasoningEffort: 'low' },
      reported: emptyTokens(), unknownUsageRecords: 1,
      issues: [{ code: 'inconsistent-total', count: 1 }, { code: 'counter-quarantined', count: 1 }] };
    const r = report([good, unknown]);
    const key = tokenGroups(r, 'codex')[0].key;
    expect(selectedTokenBurn('codex', key, 'week', { period: 'week', codex: r, zcode: null })?.value).toBe(5900);
  });
  it('未手选时优先当前周期有用量的主体；用户手选旧套餐后保留其选择', () => {
    const weekly = report([summary('old-plan'), summary('current-plan')]);
    const current = report([summary('current-plan')]);
    const reports: { period: 'auto'; codex: null; zcode: TokenReport } = { period: 'auto', codex: null, zcode: current };
    const groups = tokenGroups(weekly, 'zcode');
    expect(selectTokenGroup(groups, '', 'zcode', 'auto', reports)?.scope.providerId).toBe('current-plan');
    expect(selectTokenGroup(groups, groups[0].key, 'zcode', 'auto', reports)?.scope.providerId).toBe('old-plan');
  });
});
