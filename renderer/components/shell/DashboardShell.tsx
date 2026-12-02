import type { HistorySet, SnapshotSet, TokenCounterPeriod } from '../../../core/types';
import type { CoreConnection } from '../../hooks/useDashboard';
import type { BootPhase } from '../../hooks/useStartupSelfTest';
import { AgentPod } from '../cluster/AgentPod';
import { AgentTicker } from '../cluster/AgentTicker';
import { openAgentWindow } from '../../lib/agent-window';
import { DashboardHeader } from './DashboardHeader';

import type { TokenReport } from '../../../core/token-meter/types';
import type { PeriodTokenReports } from '../../../core/token-meter/presentation';
import { getFreshness, shouldShowValues } from '../../lib/state';
import { summarizeSnapshot } from '../../lib/snapshot-summary';

interface DashboardShellProps {
  tokens?: TokenReport | null;
  tokenError?: string | null;
  periodTokens?: PeriodTokenReports | null;
  snapshot: SnapshotSet;
  history?: HistorySet | null;
  historyError?: string | null;
  now: number;
  refreshing: boolean;
  announcement: string;
  bootPhase: BootPhase;
  selfTesting: boolean;
  connection: CoreConnection;
  error: string | null;
  tokenCounterPeriod?: TokenCounterPeriod;
  onRefresh: () => void;
  /** 站内打开玻璃设置浮层；缺省时回退为普通 /settings 跳转 */
  onOpenSettings?: () => void;
  onBack?: () => void;
}

export function DashboardShell({
  snapshot,
  history,
  historyError,
  tokens,
  tokenError,
  periodTokens,
  now,
  refreshing,
  announcement,
  bootPhase,
  selfTesting,
  connection,
  error,
  tokenCounterPeriod = 'auto',
  onRefresh,
  onOpenSettings,
  onBack,
}: DashboardShellProps) {
  const { visibleAgents, notableErrors, bannerErrors, hasMock, sourceLabel, snapshotMessage, bannerMessage } = summarizeSnapshot(snapshot, now, connection);
  const partialErrors = notableErrors.length > 0;

  return (
    <div className="dashboard dashboard--overview">
      <DashboardHeader connection={connection} sourceLabel={sourceLabel} sourceTitle={snapshotMessage || undefined}
        warning={partialErrors || hasMock}
        refreshing={refreshing} onRefresh={onRefresh} onOpenSettings={onOpenSettings} onBack={onBack} />

      {(error || bannerErrors.length > 0 || hasMock) && (
        <div className={`status-banner ${error ? 'status-banner--error' : ''}`} role="status">
          <span>{error ?? bannerMessage}</span>
          {error && <button type="button" onClick={onRefresh}>重试</button>}
        </div>
      )}

      <main className="dashboard-main">
        <div className="dashboard-overview">
          <div><span className="dashboard-overview__eyebrow">账户与工具</span><p>额度、积分与本机用量</p></div>
          <div className="dashboard-overview__counts" aria-label="仪表状态汇总">
            <span><strong>{visibleAgents.length}</strong> 个仪表</span>
            <span><i className="overview-dot" /><strong>{visibleAgents.filter(a => shouldShowValues(a.health, getFreshness(a, now))).length}</strong> 可读</span>
            {visibleAgents.some(a => a.providerName === '未配置') && <span><strong>{visibleAgents.filter(a => a.providerName === '未配置').length}</strong> 待配置</span>}
          </div>
        </div>
        <AgentTicker onOpenCopy={(index, source) => openAgentWindow(visibleAgents[index], source)}>
          {visibleAgents.map((agent) => (
            <AgentPod key={agent.id} agent={agent} now={now} bootPhase={bootPhase} selfTesting={selfTesting}
              tokenCounterPeriod={tokenCounterPeriod}
              tokens={tokens} tokenError={tokenError} periodTokens={periodTokens}
              historyPoints={history?.agents.find((item) => item.agentId === agent.id)?.points}
              historyError={historyError} />
          ))}
        </AgentTicker>
      </main>

      <div className="sr-only" aria-live="polite">{announcement}</div>
    </div>
  );
}
