import type { AgentSnapshot, SnapshotSet } from '../../core/types';
import type { CoreConnection } from '../hooks/useDashboard';
import { selectVisibleAgents } from './agent-list';

/** 不在当前列表里的数据源：按 id 前缀给出可读名称，避免横幅直接出现内部 id */
function sourceName(agentId: string, visibleAgents: AgentSnapshot[]): string {
  const visible = visibleAgents.find((agent) => agent.id === agentId)?.name;
  if (visible) return visible;
  if (agentId.startsWith('hermes:')) return 'Hermes';
  if (agentId.startsWith('deepseek-harness:')) return 'DeepSeek Harness';
  return agentId;
}

/** 去掉说明自带的句末句号：多条说明统一用「；」分隔，避免出现「。；」 */
const trimSentence = (message: string): string => message.trim().replace(/。+$/, '');

const AGENT_STATUS_ERROR_CODES = new Set(['provider-auth-required', 'provider-unreachable', 'provider-timeout']);

export function summarizeSnapshot(snapshot: SnapshotSet, now: number, connection: CoreConnection) {
  const visibleAgents = selectVisibleAgents(snapshot.agents, now);
  // 积分卡已说明本机兜底来源，横幅只保留需要关注的失败。
  const notableErrors = snapshot.errors.filter((item) =>
    !visibleAgents.some((agent) => agent.id === item.agentId && agent.providerName === '未配置' && agent.health === 'no-data')
    && !(item.code === 'provider-degraded' && visibleAgents.some((agent) => agent.id === item.agentId && agent.primary.unit === 'point')));
  // 单 agent 的登录失效与断联状态收拢到上方状态栏显示，不额外弹出独立横幅。
  const bannerErrors = notableErrors.filter((item) => !AGENT_STATUS_ERROR_CODES.has(item.code));
  const hasMock = visibleAgents.some((agent) => agent.source === 'mock');
  const sourceLabel = connection === 'offline' ? 'CORE 离线'
    : hasMock ? 'DEMO · 演示数据' : notableErrors.length ? '部分异常' : 'CORE 已连接';
  const formatError = (item: SnapshotSet['errors'][number]) => /^\(.+\)$/.test(item.agentId)
    ? trimSentence(item.message)
    : `${sourceName(item.agentId, visibleAgents)}：${trimSentence(item.message)}`;
  const snapshotMessage = [
    hasMock ? '正在显示演示数据，演示读数不代表实际账户额度' : '',
    ...notableErrors.map(formatError),
  ].filter(Boolean).join('；');
  const bannerMessage = [
    hasMock ? '正在显示演示数据，演示读数不代表实际账户额度' : '',
    ...bannerErrors.map(formatError),
  ].filter(Boolean).join('；');
  return { visibleAgents, notableErrors, bannerErrors, hasMock, sourceLabel, snapshotMessage, bannerMessage };
}
