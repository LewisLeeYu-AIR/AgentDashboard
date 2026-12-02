import type { AgentSnapshot } from '../../../core/types';
import { agentAccent } from '../../lib/status';
import { presentWalletAgent } from '../../lib/wallet-presentation';
import { AgentIcon } from '../cluster/AgentIcon';

interface WalletCardProps {
  agent: AgentSnapshot;
  now: number;
  departing?: boolean;
  onOpen: (agent: AgentSnapshot, source: HTMLButtonElement) => void;
}

export function WalletCard({ agent, now, departing, onOpen }: WalletCardProps) {
  const { title, provider, label, tone, demo } = presentWalletAgent(agent, now);
  return (
    <button
      type="button"
      className={`wallet-card wallet-accent--${agentAccent(agent.id)}`}
      data-agent-id={agent.id}
      data-flight-source={departing || undefined}
      aria-label={`${title}，${provider}，${label}${demo && label !== '演示' ? '，演示数据' : ''}`}
      onClick={(event) => onOpen(agent, event.currentTarget)}
    >
      <AgentIcon id={agent.id} name={title} relief />
      <span className="wallet-card__label">
        <span className="wallet-card__identity">
          <AgentIcon id={agent.id} name={title} />
          <span className="wallet-card__title">{title}</span>
        </span>
        <span className="wallet-card__detail">
          <span className="wallet-card__provider">{provider}</span>
          {demo && <span className="wallet-card__demo" aria-hidden="true">DEMO</span>}
          <span className={`wallet-card__dot wallet-card__dot--${tone}`} title={label}>
            <span className="sr-only">{label}</span>
          </span>
        </span>
      </span>
    </button>
  );
}
