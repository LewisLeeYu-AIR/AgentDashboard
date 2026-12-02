import type { AgentSnapshot } from '../../core/types';
import { getFreshness, shouldShowValues } from './state';

export function selectVisibleAgents(agents: readonly AgentSnapshot[], now: number): AgentSnapshot[] {
  const hermes = agents.filter((agent) => agent.toolId === 'hermes');
  const preferred = hermes.filter((agent) => !/deepseek/i.test(agent.providerName ?? ''));
  const readable = (agent: AgentSnapshot) => shouldShowValues(agent.health, getFreshness(agent, now));
  // Array.sort is stable, so tied readings keep their snapshot order.
  const [activeHermes] = (preferred.length ? preferred : hermes).sort((a, b) =>
    Number(readable(b)) - Number(readable(a)) || Date.parse(b.fetchedAt) - Date.parse(a.fetchedAt));
  return agents.filter((agent) => agent.toolId !== 'hermes' || agent === activeHermes);
}
