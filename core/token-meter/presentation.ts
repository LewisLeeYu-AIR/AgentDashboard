import { TOKEN_FIELDS, type TokenReport, type TokenSummary, type TokenVector, type UsageScope } from './types.js';
import type { CounterMetric, TokenCounterPeriod } from '../types.js';

export interface PeriodTokenReports {
  period: TokenCounterPeriod;
  codex: TokenReport | null;
  zcode: TokenReport | null;
}

export function selectedTokenBurn(agentId: string, key: string, selected: TokenCounterPeriod,
  reports?: PeriodTokenReports | null): CounterMetric | null {
  if (!reports || reports.period !== selected || (agentId !== 'codex' && agentId !== 'zcode')) return null;
  const report = reports[agentId];
  if (!report || report.coverage === 'warming') return null;
  const group = tokenGroups(report, agentId).find((g) => g.key === key);
  if (!group || group.reported.totalTokens === null || group.issues.some((i) => i.code === 'sum-overflow')) return null;
  const period = selected === 'auto' ? agentId === 'zcode' ? 'window' : 'week' : selected;
  if (period === 'window' && agentId !== 'zcode') return null;
  return { kind: 'counter', unit: 'token', value: group.reported.totalTokens, period, periodStart: report.range.from };
}

export interface TokenGroup {
  key: string;
  scope: UsageScope;
  models: string[];
  reported: TokenVector;
  daily: TokenSummary['daily'];
  unknownUsageRecords: number;
  unallocatedTokens: number;
  issues: TokenSummary['issues'];
}

/** 未手选时，优先使用本周期已有报告用量的主体，避免默认停在旧套餐。 */
export function selectTokenGroup(groups: TokenGroup[], selectedKey: string, agentId: string,
  selected: TokenCounterPeriod, reports?: PeriodTokenReports | null): TokenGroup | undefined {
  const explicit = groups.find((group) => group.key === selectedKey);
  if (explicit) return explicit;
  const report = reports?.period === selected && (agentId === 'codex' || agentId === 'zcode') ? reports[agentId] : null;
  const current = report ? tokenGroups(report, agentId) : [];
  const candidates = current.filter((group) => group.scope.isolationKey === null && group.reported.totalTokens !== null);
  const preferred = candidates.find((group) => group.reported.totalTokens! > 0) ?? candidates[0];
  return groups.find((group) => group.key === preferred?.key)
    ?? groups.find((group) => group.scope.isolationKey === null) ?? groups[0];
}

/** 同一宿主/上游/账户/套餐内合并模型；派生会话始终独立。 */
export function tokenGroups(report: TokenReport, agentId: string): TokenGroup[] {
  const groups = new Map<string, TokenGroup>();
  for (const summary of report.summaries.filter((s) => s.scope.agentId === agentId)) {
    const scope = summary.scope;
    const key = JSON.stringify([scope.agentId, scope.providerId, scope.accountRef, scope.planRef, scope.isolationKey]);
    let group = groups.get(key);
    if (!group) {
      group = { key, scope, models: [], reported: { inputTokens: null, outputTokens: null, cachedInputTokens: null,
        cacheWriteTokens: null, reasoningOutputTokens: null, totalTokens: null },
      daily: summary.daily.map((d) => ({ ...d, tokens: null })), unknownUsageRecords: 0, unallocatedTokens: 0, issues: [] };
      groups.set(key, group);
    }
    for (const field of TOKEN_FIELDS) {
      if (summary.reported[field] !== null) {
        const sum = (group.reported[field] ?? 0) + summary.reported[field]!;
        group.reported[field] = Number.isSafeInteger(sum) ? sum : null;
        if (!Number.isSafeInteger(sum)) group.issues.push({ code: 'sum-overflow', count: 1 });
      }
    }
    if (scope.modelId && !group.models.includes(scope.modelId)) group.models.push(scope.modelId);
    group.unknownUsageRecords += summary.unknownUsageRecords;
    group.unallocatedTokens += summary.unallocatedTokens;
    group.issues.push(...summary.issues);
    for (const day of summary.daily) {
      const target = group.daily.find((d) => d.date === day.date);
      if (target && day.tokens !== null) {
        const sum = (target.tokens ?? 0) + day.tokens;
        target.tokens = Number.isSafeInteger(sum) ? sum : null;
        target.coverage = day.coverage;
      }
    }
  }
  for (const group of groups.values()) {
    if (group.issues.some((i) => i.code === 'sum-overflow')) group.reported.totalTokens = null;
  }
  return [...groups.values()];
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const count = (v: unknown) => v === null || typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const coverage = (v: unknown) => ['partial', 'unknown', 'warming'].includes(String(v));
const issues = (v: unknown) => Array.isArray(v) && v.every((i) => isObject(i) && typeof i.code === 'string'
  && typeof i.count === 'number' && Number.isSafeInteger(i.count) && i.count >= 0);

export function isTokenReport(value: unknown): value is TokenReport {
  if (!isObject(value) || !Array.isArray(value.summaries) || !coverage(value.coverage)
    || typeof value.coverageLabel !== 'string' || !issues(value.issues) || !isObject(value.range)
    || !(value.syncedAt === null || typeof value.syncedAt === 'string')) return false;
  const range = value.range;
  if (!['from', 'to', 'timeZone'].every((key) => typeof range[key] === 'string')) return false;
  return value.summaries.every((s) => {
    if (!isObject(s) || !isObject(s.scope) || !isObject(s.reported)) return false;
    const scope = s.scope, reported = s.reported;
    return typeof scope.agentId === 'string' && typeof scope.providerId === 'string'
    && ['accountRef', 'planRef', 'modelId', 'reasoningEffort', 'serviceTier', 'isolationKey']
      .every((key) => scope[key] === null || typeof scope[key] === 'string')
    && TOKEN_FIELDS.every((key) => count(reported[key])) && coverage(s.coverage)
    && typeof s.unknownUsageRecords === 'number' && count(s.unknownUsageRecords)
    && typeof s.unallocatedTokens === 'number' && count(s.unallocatedTokens) && issues(s.issues)
    && Array.isArray(s.daily) && s.daily.every((d) => isObject(d) && typeof d.date === 'string'
      && count(d.tokens) && coverage(d.coverage));
  });
}
