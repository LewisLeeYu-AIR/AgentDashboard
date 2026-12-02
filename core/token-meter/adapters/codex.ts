import type { UsageAdapter } from '../types.js';
import { identity, label, object, scope, textId, timestamp, tokens } from '../values.js';

const NAMES = ['input_tokens', 'output_tokens', 'cached_input_tokens',
  'cache_write_input_tokens', 'reasoning_output_tokens', 'total_tokens'];

export function codexAdapter(directories: string[]): UsageAdapter {
  return {
    agentId: 'codex', directories,
    accepts: (name) => name.endsWith('.jsonl'),
    parse(value, state) {
      const row = object(value);
      const payload = object(row.payload);
      if (row.type === 'session_meta') {
        const id = textId(payload.id) ?? textId(payload.session_id);
        if (!id) return null;
        state.streamId = identity('codex', id);
        state.providerId = label(payload.model_provider) ?? 'unknown';
        state.accountRef = textId(payload.creator_account_id) ? identity('account', payload.creator_account_id) : null;
        const source = object(payload.source);
        state.isolationKey = payload.forked_from_id || source.subagent || source.sub_agent
          || payload.source === 'subagent' ? state.streamId : null;
        state.modelId = null;
        state.reasoningEffort = null;
        state.serviceTier = null;
        return null;
      }
      if (row.type === 'turn_context') {
        state.modelId = label(payload.model);
        state.reasoningEffort = label(payload.effort) ?? label(payload.reasoning_effort);
        state.serviceTier = label(payload.service_tier);
        return null;
      }
      if (row.type !== 'event_msg' || payload.type !== 'token_count') return null;
      const info = object(payload.info);
      if (!Object.keys(info).length) return null; // 只有额度通知，没有 Token 观测。
      const at = timestamp(row.timestamp);
      if (!at || !state.streamId) throw new Error('missing-event-identity');
      const current = tokens(object(info.total_token_usage), NAMES);
      const last = tokens(object(info.last_token_usage), NAMES);
      return {
        observationId: identity('codex-counter', state.streamId, at),
        scope: { ...scope('codex', state.providerId ?? 'unknown'), accountRef: state.accountRef ?? null,
          modelId: state.modelId ?? null, reasoningEffort: state.reasoningEffort ?? null,
          serviceTier: state.serviceTier ?? null, isolationKey: state.isolationKey ?? null },
        streamId: state.streamId, requestKey: null, responseKey: null,
        observedAt: at, basis: 'cumulative', tokens: current.tokens,
        lastTokens: Object.keys(object(info.last_token_usage)).length ? last.tokens : null,
        issues: [...new Set([...current.issues, ...last.issues])], schemaVersion: 'codex-rollout-v1',
      };
    },
  };
}
