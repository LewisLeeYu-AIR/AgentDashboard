import { Children, isValidElement, useEffect, type CSSProperties, type ReactNode } from 'react';
import { computeWalletLayout } from '../../lib/wallet-layout';
import type { AgentAccent } from '../../lib/status';
import { WalletBrand } from './WalletBrand';
import { WalletOverviewHeader } from './WalletOverviewHeader';

export type WalletMotion = 'idle' | 'intro' | 'quick';

interface WalletDeckProps {
  coverAccent?: AgentAccent;
  fillWindow?: boolean;
  agentCount: number;
  stageHeight: number;
  children: ReactNode;
  motion: WalletMotion;
  paused?: boolean;
  revealOrder?: readonly number[];
  /** 页面级的控件（连接状态/主题/设置/刷新），贴在文件夹封面底部。 */
  packToolbar?: ReactNode;
  onOpenOverview: (source: HTMLButtonElement) => void;
  onMotionEnd?: () => void;
}

export function WalletDeck({
  agentCount, stageHeight, children, motion, paused = false, revealOrder, packToolbar, coverAccent, fillWindow, onOpenOverview, onMotionEnd,
}: WalletDeckProps) {
  const { faceCount, headerHeight, pitch, cardHeight, packHeight, stagger, density, introDuration, quickDuration } =
    computeWalletLayout(agentCount, stageHeight, fillWindow);
  const cardCount = faceCount - 1; // The overview header occupies the top row.
  const order = revealOrder?.length === cardCount && new Set(revealOrder).size === cardCount
    && revealOrder.every((slot) => Number.isInteger(slot) && slot >= 0 && slot < cardCount) ? revealOrder : undefined;
  const duration = motion === 'intro' ? introDuration : quickDuration;

  useEffect(() => {
    if (motion === 'idle' || paused) return;
    // Normally the last card ends the sequence. Recover if it is removed during a refresh.
    const timer = window.setTimeout(() => onMotionEnd?.(), duration + 120);
    return () => window.clearTimeout(timer);
  }, [duration, motion, onMotionEnd, paused]);

  const geometry = {
    '--wallet-stack-count': faceCount,
    '--wallet-header-height': `${headerHeight}px`,
    '--wallet-pitch': `${pitch}px`,
    '--wallet-card-height': `${cardHeight}px`,
    '--wallet-pack-height': `${packHeight}px`,
    '--wallet-stagger': `${stagger}ms`,
  } as CSSProperties;
  return (
    <div className={`wallet-deck wallet-deck--${density}${motion === 'idle' ? '' : ` is-${motion}`}`}
      data-motion={motion} style={geometry}
      onAnimationEnd={(event) => {
        if (event.animationName !== 'wallet-card-rise' && event.animationName !== 'wallet-card-restack') return;
        if (event.target instanceof HTMLElement
          && event.target.parentElement?.style.getPropertyValue('--reveal-index') === String(cardCount - 1)) {
          onMotionEnd?.();
        }
      }}>
      {Children.toArray(children).map((card, slot) => (
        <div className="wallet-card-slot" key={isValidElement(card) ? card.key : slot} style={{
          '--slot': slot,
          '--reveal-index': order?.indexOf(slot) ?? slot,
        } as CSSProperties}>
          {card}
        </div>
      ))}
      <WalletOverviewHeader onOpenOverview={onOpenOverview} />
      <div className={coverAccent ? `wallet-pack wallet-accent--${coverAccent}` : 'wallet-pack'}>
        <div className="wallet-pack__front" aria-hidden="true" />
        <div className="wallet-pack__footer">
          <WalletBrand />
          {packToolbar && <div className="wallet-pack__toolbar">{packToolbar}</div>}
        </div>
      </div>
    </div>
  );
}
