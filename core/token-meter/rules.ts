import type { TokenVector } from './types.js';

export interface Fraction { numerator: number; denominator: number }
export interface QuotaRule {
  version: string;
  providerId: string;
  planRef: string;
  modelId: string;
  serviceTier: string | null;
  unit: string;
  sourceUrl: string;
  verifiedAt: string;
  effectiveFrom: string;
  effectiveTo: string;
  /** 每 Token 的额度单位；输入权重应用于未缓存输入。 */
  weights: { input: Fraction; cachedInput: Fraction; output: Fraction };
}
export interface RuleContext {
  providerId: string;
  planRef: string;
  modelId: string;
  serviceTier: string | null;
  occurredAt: string;
  /** 已核实的时段/档位系数；不能省略为隐式 1。 */
  multiplier: Fraction;
  nonTokenQuota: Fraction | null;
}
type Rational = { n: bigint; d: bigint };
const gcd = (a: bigint, b: bigint): bigint => b === 0n ? a : gcd(b, a % b);
function rational(n: bigint, d: bigint): Rational {
  const factor = gcd(n, d);
  return { n: n / factor, d: d / factor };
}
function fraction(value: Fraction): Rational {
  if (!value || !Number.isSafeInteger(value.numerator) || value.numerator < 0
    || !Number.isSafeInteger(value.denominator) || value.denominator <= 0) throw new Error('invalid-fraction');
  return rational(BigInt(value.numerator), BigInt(value.denominator));
}
const add = (a: Rational, b: Rational) => rational(a.n * b.d + b.n * a.d, a.d * b.d);
const multiply = (a: Rational, b: Rational) => rational(a.n * b.n, a.d * b.d);
const divide = (a: Rational, b: Rational) => rational(a.n * b.d, a.d * b.n);
const number = (a: Rational) => Number(a.n) / Number(a.d);
function validate(rule: QuotaRule, context: RuleContext): void {
  const at = Date.parse(context.occurredAt), from = Date.parse(rule.effectiveFrom), to = Date.parse(rule.effectiveTo);
  const text = (value: unknown) => typeof value === 'string' && value.trim().length > 0;
  const tier = (value: unknown) => value === null || text(value);
  if (![rule.version, rule.providerId, rule.planRef, rule.modelId, rule.unit,
    context.providerId, context.planRef, context.modelId].every(text)
    || !tier(rule.serviceTier) || !tier(context.serviceTier)
    || !/^https:\/\//.test(rule.sourceUrl) || !Number.isFinite(Date.parse(rule.verifiedAt))
    || !Number.isFinite(at) || !Number.isFinite(from) || !Number.isFinite(to) || from >= to || at < from || at >= to
    || rule.providerId !== context.providerId || rule.planRef !== context.planRef || rule.modelId !== context.modelId
    || rule.serviceTier !== context.serviceTier) throw new Error('rule-not-applicable');
  if (fraction(context.multiplier).n <= 0n) throw new Error('invalid-multiplier');
  for (const key of ['input', 'cachedInput', 'output'] as const) {
    if (fraction(rule.weights[key]).n <= 0n) throw new Error('nonpositive-weight');
  }
  if (context.nonTokenQuota === null) throw new Error('unknown-non-token-quota');
}

/** 只按已核实的分项和规则计算理论额度，不冒充供应商账单。 */
export function calculateQuota(tokens: TokenVector, rule: QuotaRule, context: RuleContext) {
  validate(rule, context);
  const input = tokens.inputTokens, cached = tokens.cachedInputTokens, output = tokens.outputTokens;
  if ([input, cached, output, tokens.totalTokens].some((n) => n === null || !Number.isSafeInteger(n) || n < 0)
    || input! < cached! || input! + output! !== tokens.totalTokens || tokens.cacheWriteTokens !== 0) {
    throw new Error('incomplete-or-incompatible-token-breakdown');
  }
  const term = (count: number, weight: Fraction) => multiply({ n: BigInt(count), d: 1n }, fraction(weight));
  const model = multiply(add(add(term(input! - cached!, rule.weights.input), term(cached!, rule.weights.cachedInput)),
    term(output!, rule.weights.output)), fraction(context.multiplier));
  const exact = add(model, fraction(context.nonTokenQuota!));
  return { value: number(exact), exact: { numerator: String(exact.n), denominator: String(exact.d) },
    unit: rule.unit, ruleVersion: rule.version, method: 'rule-calculation' as const };
}

/** 只有净模型额度、归属和权重全部明确时才允许反推区间。 */
export function estimateTokensFromQuota(consumed: Fraction, rule: QuotaRule, context: RuleContext,
  assumptions: { completeScope: boolean; settled: boolean; noRecoveryOrReset: boolean }) {
  validate(rule, context);
  if (assumptions.completeScope !== true || assumptions.settled !== true || assumptions.noRecoveryOrReset !== true) {
    throw new Error('insufficient-estimation-evidence');
  }
  const quota = fraction(consumed), nonToken = fraction(context.nonTokenQuota!);
  const netNumerator = quota.n * nonToken.d - nonToken.n * quota.d;
  if (netNumerator < 0n) throw new Error('negative-model-quota');
  const net = rational(netNumerator, quota.d * nonToken.d);
  const weights = (['input', 'cachedInput', 'output'] as const).map((key) => multiply(fraction(rule.weights[key]), fraction(context.multiplier)))
    .sort((a, b) => a.n * b.d < b.n * a.d ? -1 : a.n * b.d > b.n * a.d ? 1 : 0);
  const low = divide(net, weights[weights.length - 1]), high = divide(net, weights[0]);
  return { low: number(low), high: number(high), method: 'rule-bounds' as const, ruleVersion: rule.version,
    assumptions: ['已排除未知工具扣费、其他主体用量和未结算项', '额度为消耗量，未混入滚动恢复或重置',
      '模型、套餐、时段系数和规则版本已确认'] };
}

export function tokensFromTokenQuota(input: { unit: 'token'; limitTokens: number; usedRatio: number; ratioStep: number }) {
  if (input.unit !== 'token' || !Number.isSafeInteger(input.limitTokens) || input.limitTokens <= 0
    || !Number.isFinite(input.usedRatio) || input.usedRatio < 0 || input.usedRatio > 1
    || !Number.isFinite(input.ratioStep) || input.ratioStep < 0 || input.ratioStep > 1) throw new Error('invalid-token-quota');
  return { low: input.limitTokens * Math.max(0, input.usedRatio - input.ratioStep / 2),
    high: input.limitTokens * Math.min(1, input.usedRatio + input.ratioStep / 2),
    method: 'token-limit-bounds' as const, assumptions: ['原生额度单位确认为 Token', '比例按最近刻度取整'] };
}
