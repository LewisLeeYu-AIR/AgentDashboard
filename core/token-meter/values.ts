import { createHash } from 'node:crypto';
import { TOKEN_FIELDS, type TokenVector, type UsageScope } from './types.js';

export function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}
export function textId(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 ? value : null;
}
/** 展示字段只接受标识符，其他原始内容不落盘。 */
export function label(value: unknown): string | null {
  const text = textId(value);
  return text && /^[\w.:/ -]+$/.test(text) ? text : null;
}
export function identity(...parts: unknown[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}
export function timestamp(value: unknown): string | null {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return null;
  return new Date(value).toISOString();
}
export function emptyTokens(): TokenVector {
  return { inputTokens: null, outputTokens: null, cachedInputTokens: null,
    cacheWriteTokens: null, reasoningOutputTokens: null, totalTokens: null };
}
export function tokenNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}
export function tokens(raw: Record<string, unknown>, names: readonly string[]): { tokens: TokenVector; issues: string[] } {
  const result = emptyTokens();
  const issues: string[] = [];
  TOKEN_FIELDS.forEach((key, index) => {
    const value = raw[names[index]];
    result[key] = tokenNumber(value);
    if (value !== undefined && value !== null && result[key] === null) issues.push('invalid-token-count');
  });
  const { inputTokens: input, outputTokens: output, totalTokens: total } = result;
  if (input !== null && output !== null && total !== null && input + output !== total) issues.push('inconsistent-total');
  if (input !== null && result.cachedInputTokens !== null && result.cachedInputTokens > input) issues.push('invalid-cache-subset');
  if (output !== null && result.reasoningOutputTokens !== null && result.reasoningOutputTokens > output) issues.push('invalid-reasoning-subset');
  return { tokens: result, issues: [...new Set(issues)] };
}
export function scope(agentId: string, providerId: string): UsageScope {
  return { agentId, providerId, accountRef: null, planRef: null, modelId: null,
    reasoningEffort: null, serviceTier: null, isolationKey: null };
}
