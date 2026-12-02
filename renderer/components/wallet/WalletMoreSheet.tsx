import { useEffect, useRef, type ComponentProps, type KeyboardEvent } from 'react';
import type { AgentSnapshot } from '../../../core/types';
import { WalletCard } from './WalletCard';

interface WalletMoreSheetProps {
  agents: AgentSnapshot[];
  now: number;
  onOpenAgent: ComponentProps<typeof WalletCard>['onOpen'];
  onClose: () => void;
}

export function WalletMoreSheet({ agents, now, onOpenAgent, onClose }: WalletMoreSheetProps) {
  const panel = useRef<HTMLElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!panel.current?.contains(document.activeElement)) closeButton.current?.focus();
  }, [agents]);

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
    if (event.key !== 'Tab') return;
    const buttons = panel.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)');
    if (!buttons?.length) return;
    const first = buttons[0];
    const last = buttons[buttons.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  return (
    <div className="wallet-more" onClick={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <section ref={panel} className="wallet-more__sheet" role="dialog" aria-modal="true"
        aria-labelledby="wallet-more-title" onKeyDown={onKeyDown}>
        <header className="wallet-more__header">
          <h2 id="wallet-more-title">更多 agent</h2>
          <button type="button" className="wallet-more-card" ref={closeButton} onClick={onClose}>关闭</button>
        </header>
        <div className="wallet-more__grid">
          {agents.map((agent) => <WalletCard key={agent.id} agent={agent} now={now} onOpen={onOpenAgent} />)}
        </div>
      </section>
    </div>
  );
}
