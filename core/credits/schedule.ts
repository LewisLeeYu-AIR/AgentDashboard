import type { AgentSnapshot } from '../types.js';
import { CREDIT_AGENT_IDS, DEFAULT_CREDIT_REFRESH_SEC, type CreditAgentId, type CreditsConfig } from './types.js';

export function isCreditAgent(id: string): id is CreditAgentId {
  return CREDIT_AGENT_IDS.some((value) => value === id);
}

/** 记录查询尝试时间；保留旧快照时间，不用页面轮询时间伪造新读数。 */
export class CreditSchedule {
  private readonly attemptedAt = new Map<string, number>();

  constructor(previous: readonly AgentSnapshot[] = []) {
    for (const agent of previous) {
      // 旧版本未记录查询周期，升级后补查一次以生成带周期的新快照。
      if (isCreditAgent(agent.id) && agent.refreshIntervalSec !== undefined) {
        const at = Date.parse(agent.fetchedAt);
        if (Number.isFinite(at)) this.attemptedAt.set(agent.id, Math.min(at, Date.now()));
      }
    }
  }

  interval(id: CreditAgentId, config?: CreditsConfig) {
    return config?.refreshIntervals?.[id] ?? DEFAULT_CREDIT_REFRESH_SEC;
  }

  due(id: CreditAgentId, config?: CreditsConfig, now = Date.now()): boolean {
    const last = this.attemptedAt.get(id);
    return last === undefined || now - last >= this.interval(id, config) * 1000;
  }

  record(id: CreditAgentId): void {
    this.attemptedAt.set(id, Date.now());
  }

  clear(): void {
    this.attemptedAt.clear();
  }
}
