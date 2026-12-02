import type { AgentSnapshot, TokenCounterPeriod } from '../types.js';
import type { TokenMeter } from './types.js';
import { periodRange } from './periods.js';
import { tokenGroups } from './presentation.js';

/** 仅投影已报告用量；多主体和不明确的套餐窗口保留为空。 */
export async function attachTokenBurn(agent: AgentSnapshot, meter: TokenMeter, selected: TokenCounterPeriod,
  now = Date.now()): Promise<AgentSnapshot> {
  if (!['codex', 'zcode'].includes(agent.id) || agent.source !== 'api') return agent;
  let period: 'day' | 'week' | 'window';
  if (selected === 'window') {
    if (agent.id !== 'zcode') return { ...agent, burn: null, burnNote: '额度窗口范围未确认，请选择今日或本周' };
    period = 'window';
  } else period = selected === 'auto' ? agent.id === 'zcode' ? 'window' : 'week' : selected;
  const range = periodRange(period === 'window' ? 'rolling-5h' : period === 'week' ? 'calendar-week' : 'day', now);
  const report = await meter.query({ agentId: agent.id }, range);
  const groups = tokenGroups(report, agent.id).filter((g) => g.scope.isolationKey === null);
  const group = groups[0];
  const unsafe = !group || groups.length !== 1 || report.coverage === 'warming'
    || group.scope.providerId === 'unknown' || group.issues.some((i) =>
      i.code === 'sum-overflow');
  const value = unsafe ? null : group.reported.totalTokens;
  return { ...agent, burn: value === null ? null : { kind: 'counter', unit: 'token', value,
    period, periodStart: range.from },
    burnNote: groups.length > 1 ? '存在多个日志主体，请在下方分别查看'
      : report.coverage === 'warming' ? '本机 Token 记录回填中'
        : `本机已报告小计 · ${group?.scope.providerId ?? '暂无记录'}；未确认与当前额度属于同一账户`,
  };
}
