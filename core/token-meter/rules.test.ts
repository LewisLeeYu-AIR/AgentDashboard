import { expect, it } from 'vitest';
import { calculateQuota, estimateTokensFromQuota, tokensFromTokenQuota, type QuotaRule, type RuleContext } from './rules.js';
const rule: QuotaRule = { version: 'fixture-v1', providerId: 'example', planRef: 'plan', modelId: 'model',
  serviceTier: null, unit: 'credit', sourceUrl: 'https://example.com/rules', verifiedAt: '2026-11-06T00:00:00Z',
  effectiveFrom: '2026-11-01T00:00:00Z', effectiveTo: '2026-12-01T00:00:00Z',
  weights: { input: { numerator: 2, denominator: 10000 }, cachedInput: { numerator: 1, denominator: 10000 },
    output: { numerator: 8, denominator: 10000 } } };
const context: RuleContext = { providerId: 'example', planRef: 'plan', modelId: 'model', serviceTier: null,
  occurredAt: '2026-11-06T00:00:00Z', multiplier: { numerator: 1, denominator: 2 },
  nonTokenQuota: { numerator: 0, denominator: 1 } };
it('按未缓存输入、缓存、输出计算；有理数不累积浮点误差', () => {
  const result = calculateQuota({ inputTokens: 5000, cachedInputTokens: 1500, outputTokens: 900,
    totalTokens: 5900, cacheWriteTokens: 0, reasoningOutputTokens: 200 }, rule, context);
  expect(result.value).toBe(0.785);
  expect(result.exact).toEqual({ numerator: '157', denominator: '200' });
});
it('额度只反推条件范围；规则过期、主体不同、未知工具、滚动恢复均拒绝', () => {
  const assumptions = { completeScope: true, settled: true, noRecoveryOrReset: true };
  expect(estimateTokensFromQuota({ numerator: 1, denominator: 1 }, rule, context, assumptions)).toMatchObject({ low: 2500, high: 20000 });
  for (const changed of [{ ...context, modelId: 'other' }, { ...context, occurredAt: rule.effectiveTo },
    { ...context, nonTokenQuota: null }]) {
    expect(() => estimateTokensFromQuota({ numerator: 1, denominator: 1 }, rule, changed, assumptions)).toThrow();
  }
  expect(() => estimateTokensFromQuota({ numerator: 1, denominator: 1 }, rule, context,
    { ...assumptions, noRecoveryOrReset: false })).toThrow();
});
it('明确 Token 上限才可从比例计算，并保留比例取整区间', () => {
  expect(tokensFromTokenQuota({ unit: 'token', limitTokens: 100000, usedRatio: 0.25, ratioStep: 0.01 }))
    .toMatchObject({ low: 24500, high: 25500 });
  expect(() => tokensFromTokenQuota({ unit: 'credit' as 'token', limitTokens: 100, usedRatio: 0.25, ratioStep: 0.01 })).toThrow();
});
it('JSON 调用方不能用字符串 false、缺失权重或缺失主体绕过条件检查', () => {
  const assumptions = { completeScope: true, settled: true, noRecoveryOrReset: true };
  expect(() => estimateTokensFromQuota({ numerator: 1, denominator: 1 }, rule, context,
    { ...assumptions, settled: 'false' as unknown as boolean })).toThrow();
  expect(() => estimateTokensFromQuota({ numerator: 1, denominator: 1 },
    { ...rule, weights: { input: rule.weights.input } as QuotaRule['weights'] }, context, assumptions)).toThrow();
  expect(() => estimateTokensFromQuota({ numerator: 1, denominator: 1 },
    { ...rule, providerId: undefined as unknown as string },
    { ...context, providerId: undefined as unknown as string }, assumptions)).toThrow();
});
