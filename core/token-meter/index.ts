import { homedir } from 'node:os';
import { join } from 'node:path';
import { readZcodeAccountRefs } from '../providers/zcode-reset.js';
import { codexAdapter } from './adapters/codex.js';
import { zcodeAdapter } from './adapters/zcode.js';
import { TokenLedger } from './ledger.js';
import { summarize } from './query.js';
import { identity } from './values.js';
import type { TokenMeter, UsageAdapter, UsageObservation } from './types.js';
export type * from './types.js';

export interface MeterOptions {
  directory: string;
  adapters?: UsageAdapter[];
  /** 测试注入用；缺省时读真实 Z Code 凭据的账户槽位。 */
  accountRefs?: Map<string, string>;
  now?: () => number;
}
export function createTokenMeter({ directory, adapters, accountRefs: injectedRefs, now }: MeterOptions): TokenMeter {
  const codexHome = process.env.CODEX_HOME ?? join(homedir(), '.codex');
  // 只补空缺的账户归属；已确认的观测不覆写，账户切换后新旧用量自然分组。
  const accountRefs = injectedRefs ?? readZcodeAccountRefs(join(homedir(), '.zcode', 'v2', 'credentials.json'));
  const migrate = (o: UsageObservation): UsageObservation => {
    if (o.scope.agentId !== 'zcode' || !o.scope.planRef || o.scope.accountRef) return o;
    const key = accountRefs.get(o.scope.planRef);
    return key ? { ...o, scope: { ...o.scope, accountRef: identity('account', key) } } : o;
  };
  const ledger = new TokenLedger(directory, adapters ?? [
    codexAdapter([join(codexHome, 'sessions'), join(codexHome, 'archived_sessions')]),
    zcodeAdapter([join(homedir(), '.zcode', 'cli', 'rollout')], accountRefs),
  ], now, migrate);
  return {
    sync: (options) => ledger.sync(options),
    async query(scope, range) {
      await ledger.loaded();
      const summaries = summarize([...ledger.observations.values()], scope, range, ledger.warming);
      return { summaries, range, coverage: ledger.warming ? 'warming'
        : summaries.some((s) => s.reported.totalTokens !== null) ? 'partial' : 'unknown',
      coverageLabel: '仅本机已记录用量；不含未落盘、其他设备或未识别来源',
      syncedAt: ledger.syncedAt, issues: ledger.issues };
    },
  };
}
