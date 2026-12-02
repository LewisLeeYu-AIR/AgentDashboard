import type { UsageAdapter } from '../types.js';
import { identity, label, object, scope, textId, timestamp, tokens } from '../values.js';

/** accountRefs：账户槽位 → 稳定 key id（来自凭据解密）；命中时用量归到已确认账户。 */
export function zcodeAdapter(directories: string[], accountRefs?: Map<string, string>): UsageAdapter {
  return {
    agentId: 'zcode', directories,
    accepts: (name) => /^model-io-.*\.jsonl$/.test(name),
    parse(value) {
      const row = object(value);
      if (row.type !== 'model_io') return null;
      const model = object(row.model);
      const response = object(row.response);
      const provider = label(model.providerId) ?? 'unknown';
      const session = textId(row.sessionId);
      const request = textId(row.requestId);
      const responseId = textId(response.responseId);
      const attempt = typeof row.attempt === 'number' && Number.isSafeInteger(row.attempt) && row.attempt >= 0 ? row.attempt : null;
      const at = timestamp(row.completedAt);
      if (!at || !session || (!responseId && (!request || attempt === null))) throw new Error('missing-event-identity');
      const requestKey = request && attempt !== null ? identity('z-request', provider, session, request, attempt) : null;
      const responseKey = responseId ? identity('z-response', provider, responseId) : null;
      const normalized = tokens(object(response.usage), ['inputTokens', 'outputTokens', 'cacheReadTokens',
        'cacheWriteTokens', 'reasoningTokens', 'totalTokens']);
      // 非零缓存写入的本地日志语义尚未核对，保留数量但禁止规则换算。
      if ((normalized.tokens.cacheWriteTokens ?? 0) > 0) normalized.issues.push('unverified-cache-write');
      const planRef = provider.startsWith('account:') ? provider.slice('account:'.length) : null;
      const accountKey = planRef ? accountRefs?.get(planRef) : undefined;
      return {
        observationId: responseKey ?? requestKey!,
        scope: { ...scope('zcode', provider), modelId: label(model.modelId), planRef,
          accountRef: accountKey ? identity('account', accountKey) : null },
        streamId: identity('zcode', session), requestKey, responseKey,
        observedAt: at, basis: 'request', tokens: normalized.tokens, lastTokens: null,
        issues: normalized.issues, schemaVersion: 'zcode-model-io-v1',
      };
    },
  };
}
