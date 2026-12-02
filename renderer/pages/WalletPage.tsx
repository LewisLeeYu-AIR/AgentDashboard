import { useEffect, useRef, useState, type ComponentProps } from 'react';
import type { SnapshotSet } from '../../core/types';
import { DashboardToolbar } from '../components/shell/DashboardToolbar';
import { WalletCard } from '../components/wallet/WalletCard';
import { WalletDeck, type WalletMotion } from '../components/wallet/WalletDeck';
import { WalletMoreSheet } from '../components/wallet/WalletMoreSheet';
import { summarizeSnapshot } from '../lib/snapshot-summary';
import { agentAccent } from '../lib/status';
import { WALLET_AGENTS_WITH_MORE, WALLET_AGENT_LIMIT } from '../lib/wallet-layout';

interface WalletPageProps extends Pick<ComponentProps<typeof DashboardToolbar>,
  'connection' | 'refreshing' | 'onOpenSettings' | 'onRefresh'> {
  snapshot: SnapshotSet;
  now: number;
  error?: string | null;
  announcement?: string;
  active?: boolean;
  motion?: WalletMotion;
  paused?: boolean;
  departingAgentId?: string;
  onMotionEnd?: () => void;
  onOpenAgent: ComponentProps<typeof WalletCard>['onOpen'];
  onOpenOverview: (source: HTMLButtonElement) => void;
}

export function WalletPage({
  snapshot, now, connection, refreshing, error, announcement, active = true, motion = 'idle', paused, onMotionEnd, departingAgentId,
  onOpenSettings, onRefresh, onOpenAgent, onOpenOverview,
}: WalletPageProps) {
  const folderWindow = typeof document !== 'undefined' && document.documentElement.classList.contains('folder-window');
  const [stageHeight, setStageHeight] = useState(() =>
    typeof window === 'undefined' ? 580 : Math.max(0, window.innerHeight - (folderWindow ? 0 : 140)));
  const [motionStart, setMotionStart] = useState({ motion, snapshot, stageHeight, now });
  const [moreOpen, setMoreOpen] = useState(false);
  const walletBody = useRef<HTMLDivElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  // Keep the same slots through a sequence, even if a refresh changes the agent count.
  const frame = motionStart.motion === motion ? motionStart : { motion, snapshot, stageHeight, now };
  if (frame !== motionStart) setMotionStart(frame);
  const deckSnapshot = motion === 'idle' ? snapshot : frame.snapshot;
  const deckHeight = motion === 'idle' ? stageHeight : frame.stageHeight;
  const { visibleAgents, notableErrors, bannerErrors, hasMock, sourceLabel, snapshotMessage, bannerMessage } =
    summarizeSnapshot(deckSnapshot, motion === 'idle' ? now : frame.now, connection);
  const hasMore = visibleAgents.length > WALLET_AGENT_LIMIT;
  const shown = hasMore ? visibleAgents.slice(0, WALLET_AGENTS_WITH_MORE) : visibleAgents;
  const showMore = active && hasMore && moreOpen;

  useEffect(() => {
    const measure = () => setStageHeight(Math.max(0, window.innerHeight - (folderWindow ? 0 : 140)));
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [folderWindow]);

  useEffect(() => {
    if (!moreOpen || (active && hasMore)) return;
    setMoreOpen(false);
    if (active) walletBody.current?.querySelector('h1')?.focus({ preventScroll: true });
  }, [active, hasMore, moreOpen]);

  function closeMore() {
    setMoreOpen(false);
    requestAnimationFrame(() => (moreButton.current ?? walletBody.current?.querySelector('h1'))?.focus());
  }

  const openAgent: WalletPageProps['onOpenAgent'] = (agent, source) => {
    const current = snapshot.agents.find((item) => item.id === agent.id);
    if (current) onOpenAgent(current, source);
    else onMotionEnd?.();
  };

  return (
    <div className="dashboard wallet-page">
      <div className="wallet-page__body" ref={walletBody} inert={showMore}>
        {/* 顶部栏已并入文件夹封面；保留可聚焦的无障碍标题供返回时恢复焦点 */}
        <h1 className="sr-only" tabIndex={-1}>AGENTDASHBOARD</h1>
        {(error || bannerErrors.length > 0) && (
          <div className={`status-banner ${error ? 'status-banner--error' : ''}`} role="status">
            <span>{error ?? bannerMessage}</span>
            {error && <button type="button" onClick={onRefresh}>重试</button>}
          </div>
        )}
        <main className="wallet-page__main">
          <WalletDeck agentCount={visibleAgents.length} stageHeight={deckHeight} motion={motion} paused={paused}
            fillWindow={folderWindow}
            coverAccent={shown[0] && agentAccent(shown[0].id)}
            onOpenOverview={onOpenOverview}
            packToolbar={<DashboardToolbar connection={connection} sourceLabel={sourceLabel}
              sourceTitle={snapshotMessage || undefined}
              warning={hasMock || notableErrors.length > 0} refreshing={refreshing}
              onRefresh={onRefresh} onOpenSettings={onOpenSettings} />}
            onMotionEnd={onMotionEnd}>
            {shown.map((agent) => <WalletCard key={agent.id} agent={agent} now={now} onOpen={openAgent}
              departing={agent.id === departingAgentId} />)}
            {shown.length === 0 && (
              <button type="button" className="wallet-card wallet-card--special" onClick={onOpenSettings}>
                <span className="wallet-card__label">尚未发现 agent <span className="wallet-card__provider">打开设置</span></span>
              </button>
            )}
            {hasMore && (
              <button type="button" className="wallet-card wallet-more-card wallet-card--special"
                ref={moreButton} data-wallet-focus="more" aria-haspopup="dialog"
                onClick={() => setMoreOpen(true)}>
                <span className="wallet-card__label">更多 agent <span className="wallet-card__provider">(+{visibleAgents.length - WALLET_AGENTS_WITH_MORE})</span></span>
              </button>
            )}
          </WalletDeck>
          <p className="wallet-page__hint">点击 Agent 卡片打开仪表盘</p>
        </main>
        <div className="sr-only" aria-live="polite">{announcement}</div>
      </div>
      {showMore && <WalletMoreSheet agents={visibleAgents} now={now} onClose={closeMore}
        onOpenAgent={openAgent} />}
    </div>
  );
}
