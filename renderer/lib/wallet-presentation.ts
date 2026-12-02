import type { AgentSnapshot } from '../../core/types';
import { toolName } from './agent-presentation';
import { getFreshness } from './state';
import { podStatus, type PodStatusTone } from './status';

export function presentWalletAgent(agent: AgentSnapshot, now: number) {
  const title = toolName(agent);
  const unconfigured = agent.providerName === '未配置';
  const provider = agent.providerName && !unconfigured ? agent.providerName
    : agent.toolId ? '服务商待配置'
      : agent.primary.unit !== 'point' ? '额度与本机用量'
        : agent.primary.kind === 'ratio' ? '账户积分 · 服务商读数' : '积分与本机用量';
  const demo = agent.source === 'mock';
  const status: { label: string; tone: PodStatusTone } = unconfigured ? { label: '待配置', tone: 'muted' }
    : demo ? { label: '演示', tone: 'muted' }
      : podStatus(agent, getFreshness(agent, now), now);
  return { title, provider, demo, ...status };
}
