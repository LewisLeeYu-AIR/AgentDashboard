import { TOKEN_FIELDS, type TokenRange, type TokenSummary, type TokenVector, type UsageObservation, type UsageScope } from './types.js';
import { dateKey, rangeDays, validateRange } from './periods.js';
import { emptyTokens } from './values.js';

interface Contribution {
  observation: UsageObservation;
  tokens: TokenVector;
  from: string | null;
  issues: string[];
  unallocated: number;
}
const same = (a: TokenVector, b: TokenVector) => TOKEN_FIELDS.every((key) => a[key] === b[key]);
const matchesLast = (delta: TokenVector, last: TokenVector) => delta.totalTokens !== null
  && delta.totalTokens === last.totalTokens && ['inputTokens', 'outputTokens'].every((key) => {
    const k = key as keyof TokenVector;
    return delta[k] === null || last[k] === null || delta[k] === last[k];
  });

/** 重放原始规范观测，迟到记录会重新参与差分，不累加已经算过的 delta。 */
function contributions(observations: UsageObservation[]): Contribution[] {
  const previous = new Map<string, UsageObservation>();
  const quarantined = new Set<string>();
  const result: Contribution[] = [];
  for (const observation of [...observations].sort((a, b) => a.observedAt.localeCompare(b.observedAt)
    || a.observationId.localeCompare(b.observationId))) {
    const item: Contribution = { observation, tokens: observation.tokens, from: null,
      issues: [...observation.issues], unallocated: 0 };
    if (observation.scope.isolationKey) item.issues.push('isolated-session');
    if (observation.basis === 'request') { result.push(item); continue; }
    const prev = previous.get(observation.streamId);
    const total = observation.tokens.totalTokens;
    if (observation.issues.includes('counter-quarantined')) quarantined.add(observation.streamId);
    if (total === null || quarantined.has(observation.streamId)) {
      item.tokens = emptyTokens();
      item.issues.push(total === null ? 'missing-cumulative-total' : 'counter-quarantined');
      result.push(item); continue;
    }
    if (prev && (same(prev.tokens, observation.tokens) || (prev.tokens.totalTokens === total
      && TOKEN_FIELDS.every((key) => prev.tokens[key] === null || observation.tokens[key] === null
        || prev.tokens[key] === observation.tokens[key])))) continue;
    if (prev && (TOKEN_FIELDS.some((key) => observation.tokens[key] !== null && prev.tokens[key] !== null
      && observation.tokens[key]! < prev.tokens[key]!) || total === prev.tokens.totalTokens)) {
      quarantined.add(observation.streamId);
      item.tokens = emptyTokens();
      item.issues.push('counter-decreased-or-revised');
      result.push(item); continue;
    }
    previous.set(observation.streamId, observation);
    const sameOwner = prev && prev.scope.providerId === observation.scope.providerId
      && prev.scope.accountRef === observation.scope.accountRef;
    if (!sameOwner) {
      const last = observation.lastTokens;
      if (last?.totalTokens !== null && last?.totalTokens !== undefined && last.totalTokens <= total) {
        item.tokens = last;
        item.unallocated = total - last.totalTokens;
      } else {
        item.tokens = emptyTokens();
        item.unallocated = total;
      }
      if (item.unallocated || !last) item.issues.push('unknown-baseline');
      result.push(item); continue;
    }
    const delta = emptyTokens();
    for (const key of TOKEN_FIELDS) {
      const current = observation.tokens[key], before = prev.tokens[key];
      delta[key] = current !== null && before !== null ? current - before : null;
    }
    item.tokens = delta;
    if (!observation.lastTokens || !matchesLast(delta, observation.lastTokens)) {
      item.from = prev.observedAt;
      item.issues.push('interval-usage');
      // 区间内可能换模型，不能把整个区间追溯归属给最后一个模型。
      if (prev.scope.modelId !== observation.scope.modelId || prev.scope.reasoningEffort !== observation.scope.reasoningEffort) {
        item.observation = { ...observation, scope: { ...observation.scope, modelId: null, reasoningEffort: null } };
        item.issues.push('unallocated-model');
      }
    }
    result.push(item);
  }
  return result;
}

export function summarize(observations: UsageObservation[], filter: Partial<UsageScope>, range: TokenRange,
  warming: boolean): TokenSummary[] {
  validateRange(range);
  const from = Date.parse(range.from), to = Date.parse(range.to);
  const groups = new Map<string, { summary: TokenSummary; issues: Map<string, number> }>();
  // 先按宿主筛选；模型/套餐仍须在差分之后筛选，以保留同一流的前置基线。
  for (const item of contributions(filter.agentId ? observations.filter((o) => o.scope.agentId === filter.agentId) : observations)) {
    const { observation } = item;
    if (!Object.entries(filter).every(([key, value]) => observation.scope[key as keyof UsageScope] === value)) continue;
    const at = Date.parse(observation.observedAt);
    const start = item.from ? Date.parse(item.from) : at;
    if (at < from || start >= to) continue;
    const key = JSON.stringify(observation.scope);
    let entry = groups.get(key);
    if (!entry) {
      entry = { issues: new Map(), summary: { scope: observation.scope, range, reported: emptyTokens(),
        method: observation.basis === 'request' ? 'reported' : 'counter-delta', coverage: warming ? 'warming' : 'partial',
        records: 0, unknownUsageRecords: 0, issues: [], unallocatedTokens: 0,
        daily: rangeDays(range).map((date) => ({ date, tokens: null, coverage: warming ? 'warming' : 'unknown' })),
        calculatedQuota: null, estimatedTokens: null } };
      groups.set(key, entry);
    }
    const { summary, issues } = entry;
    const issue = (code: string) => issues.set(code, (issues.get(code) ?? 0) + 1);
    item.issues.forEach(issue);
    // 异常只隔离对应观测，不能让同一主体的全部有效小计一起消失。
    const tokens = item.tokens;
    if (tokens.totalTokens !== null && (item.issues.some((code) =>
      ['inconsistent-total', 'invalid-token-count', 'invalid-cache-subset', 'invalid-reasoning-subset'].includes(code))
      || (tokens.inputTokens !== null && tokens.outputTokens !== null
        && tokens.inputTokens + tokens.outputTokens !== tokens.totalTokens))) {
      item.tokens = emptyTokens();
      issue('excluded-token-record');
    }
    if (at >= to || start < from) {
      issue('range-overlap-unallocated');
      summary.unallocatedTokens += item.tokens.totalTokens ?? 0;
      continue;
    }
    summary.records += 1;
    const method = observation.basis === 'request' ? 'reported' : 'counter-delta';
    if (summary.method !== method) summary.method = 'mixed';
    summary.unallocatedTokens += item.unallocated;
    if (item.tokens.totalTokens === null) summary.unknownUsageRecords += 1;
    for (const field of TOKEN_FIELDS) {
      const value = item.tokens[field];
      if (value === null) continue;
      const sum = (summary.reported[field] ?? 0) + value;
      if (!Number.isSafeInteger(sum)) { issue('sum-overflow'); summary.reported[field] = null; }
      else if (!issues.has('sum-overflow')) summary.reported[field] = sum;
    }
    const day = dateKey(at, range.timeZone);
    if (item.from && dateKey(start, range.timeZone) !== day) {
      issue('daily-unallocated');
      summary.unallocatedTokens += item.tokens.totalTokens ?? 0;
    } else {
      const bucket = summary.daily.find((entry) => entry.date === day)!;
      if (item.tokens.totalTokens !== null) {
        const sum = (bucket.tokens ?? 0) + item.tokens.totalTokens;
        bucket.tokens = Number.isSafeInteger(sum) ? sum : null;
        bucket.coverage = warming ? 'warming' : 'partial';
      }
    }
  }
  return [...groups.values()].map(({ summary, issues }) => ({ ...summary,
    issues: [...issues].map(([code, count]) => ({ code, count })),
    coverage: warming ? 'warming' : summary.reported.totalTokens === null ? 'unknown' : 'partial',
  }));
}
