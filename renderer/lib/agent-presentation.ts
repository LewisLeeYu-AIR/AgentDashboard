import type { AgentSnapshot, Metric } from '../../core/types';
import { QUOTA_TOOL_ID } from '../../core/quota-sources';

const TOOL_NAMES: Record<string, string> = {
  'deepseek-harness': 'DeepSeek Harness', hermes: 'Hermes',
};
export function toolName(agent: AgentSnapshot): string {
  return TOOL_NAMES[agent.toolId ?? ''] ?? agent.name;
}
function label(metric: Metric, displayLabel: string): Metric {
  return { ...metric, ...{ displayLabel } };
}
/** 只修饰当前渲染对象，不更改 API 快照或历史记录。 */
export function presentAgent(agent: AgentSnapshot): AgentSnapshot {
  if (!agent.toolId) return agent;
  if (agent.toolId === QUOTA_TOOL_ID) {
    const quotaLabel = (metric: Metric): Metric => metric.kind === 'absolute'
      ? label(metric, ['usd', 'cny'].includes(metric.unit) ? '账户余额' : '剩余额度')
      : metric.kind === 'ratio' && metric.window.kind === 'custom'
        ? label(metric, metric.window.durationMs === 86_400_000 ? '每日剩余' : '剩余额度') : metric;
    return { ...agent, primary: quotaLabel(agent.primary) };
  }
  const account = agent.toolId === 'deepseek-harness' && agent.providerName === 'DeepSeek 账号';
  const primary = agent.providerName === '未配置' ? label(agent.primary, '待配置') : agent.primary.kind === 'counter' ? label(agent.primary, '本机 Token')
    : agent.primary.kind === 'absolute' && ['cny', 'usd'].includes(agent.primary.unit)
      ? label(agent.primary, account ? '充值余额' : '账户余额') : agent.primary;
  return { ...agent, primary };
}
export function metricDisplayLabel(metric: Metric, fallback: string): string {
  return 'displayLabel' in metric && typeof metric.displayLabel === 'string' ? metric.displayLabel : fallback;
}
