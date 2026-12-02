import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type Ref } from 'react';
import { revealAgentTab } from '../lib/agent-window';
import type { AgentSnapshot, SnapshotSet } from '../../core/types';
import type { TokenReport } from '../../core/token-meter/types';
import { getTokens } from '../api';
import { AgentDetail } from '../components/agent/AgentDetail';
import { AgentPod } from '../components/cluster/AgentPod';
import { AgentIcon } from '../components/cluster/AgentIcon';
import { DashboardHeader } from '../components/shell/DashboardHeader';
import { detailEligibility, detailError, detailLabel, detailNote, presentDetailStatus } from '../lib/agent-detail';
import { toolName } from '../lib/agent-presentation';
import { agentAccent } from '../lib/status';
import { selectedQuotaGroup } from '../../core/antigravity-quota';
import { QUOTA_TOOL_ID } from '../../core/quota-sources';

const HEADER_STATUS_ERROR_CODES = new Set(['provider-auth-required', 'provider-unreachable', 'provider-timeout']);

interface AgentPageProps extends Omit<ComponentProps<typeof AgentPod>, 'agent' | 'detailLayout' | 'heatmapTokens'>,
  Pick<ComponentProps<typeof DashboardHeader>, 'onRefresh' | 'onOpenSettings' | 'refreshing' | 'connection'> {
  agent?: AgentSnapshot;
  activeGroup?: string;
  onSelectGroup?: (name: string) => void;
  errors: SnapshotSet['errors'];
  connectionError: string | null;
  announcement: string;
  removed: boolean;
  standalone?: boolean;
  live?: boolean;
  animateContent?: boolean;
  frameRef?: Ref<HTMLDivElement>;
  onBack: () => void;
}

export function AgentPage({
  agent, activeGroup, onSelectGroup, errors, connectionError, announcement, removed, standalone = false, live = true, frameRef, animateContent,
  onBack, onRefresh, onOpenSettings, refreshing, connection, ...podProps
}: AgentPageProps) {
  const backLabel = standalone ? '返回来源页' : '返回卡包';
  const stage = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (standalone && stage.current) return revealAgentTab(stage.current);
  }, [standalone]);
  const status = agent ? presentDetailStatus(agent, podProps.now, removed) : null;
  const statusErrors = errors.filter((error) => HEADER_STATUS_ERROR_CODES.has(error.code));
  const noticeErrors = errors.filter((error) => !HEADER_STATUS_ERROR_CODES.has(error.code));
  const hasAuthError = statusErrors.some((error) => error.code === 'provider-auth-required');
  const hasOfflineError = statusErrors.some((error) => error.code === 'provider-unreachable' || error.code === 'provider-timeout');
  const isOffline = connection === 'offline' || Boolean(connectionError);
  const label = isOffline ? 'CORE 离线'
    : hasAuthError ? (agent?.toolId === QUOTA_TOOL_ID ? '凭据异常' : '需登录')
    : hasOfflineError ? '离线'
    : status?.label ?? '无数据';
  const tone = isOffline || hasAuthError || hasOfflineError ? 'danger' : status?.tone ?? 'muted';
  const sourceTitle = [
    connectionError ? detailError('', connectionError) : '',
    ...statusErrors.map((error) => detailError(error.code, error.message)),
  ].filter(Boolean).join('；') || undefined;
  const canShowReadings = status?.detailReadable === true;
  const meterAgent = live && canShowReadings && connection === 'online' && agent && !agent.toolId
    && agent.source !== 'mock' && agent.primary.unit !== 'point' && (agent.id === 'codex' || agent.id === 'zcode')
    ? agent.id : null;
  const [heatmapReport, setHeatmapReport] = useState<{ agentId: string; report: TokenReport } | null>(null);
  const weeklyTokens = podProps.tokens;
  const group = agent?.quotaGroups?.length ? selectedQuotaGroup(agent.quotaGroups, activeGroup) : undefined;

  useEffect(() => {
    if (!meterAgent) return;
    const controller = new AbortController();
    void getTokens('last-90-days', meterAgent, controller.signal).then((report) => {
      if (!controller.signal.aborted) setHeatmapReport({ agentId: meterAgent, report });
    }, () => {
      if (!controller.signal.aborted) setHeatmapReport(null);
    });
    return () => controller.abort();
  }, [meterAgent, weeklyTokens]);

  const podAgent = agent && {
    ...agent,
    name: detailLabel(agent.name) ?? 'Agent',
    providerName: detailLabel(agent.providerName),
    health: removed || agent.health === 'unreachable' || !status?.timestamp ? 'no-data' as const : agent.health,
    degraded: detailNote(agent.degraded) ?? undefined,
    burnNote: detailNote(agent.burnNote) ?? undefined,
    reset: canShowReadings && !status?.demo ? detailEligibility(agent, podProps.now) : null,
    resetStatus: canShowReadings && !status?.demo && agent.resetStatus ? {
      ...agent.resetStatus, note: detailNote(agent.resetStatus.note) ?? undefined,
    } : undefined,
  };

  useEffect(() => {
    if (live) stage.current?.querySelector<HTMLButtonElement>('.agent-stage__back')?.focus({ preventScroll: true });
  }, [live]);

  return (
    <section className={`agent-stage${live ? '' : ' is-entering'}`} data-detail-tone={tone}
      data-agent-accent={agent ? agentAccent(agent.id) : undefined}
      ref={stage} aria-label="单 Agent 仪表盘" inert={!live} aria-hidden={!live}>
      {podAgent && (
        <div className="agent-stage__board" aria-hidden="true">
          <AgentIcon id={podAgent.id} name={toolName(podAgent)} relief="board" />
        </div>
      )}
      <div className="agent-stage__frame" ref={frameRef}>
        <DashboardHeader backLabel={backLabel} connection={isOffline ? 'offline' : connection} sourceLabel={label}
          sourceTitle={sourceTitle} refreshing={refreshing}
          warning={tone !== 'ok'}
          title={podAgent ? toolName(podAgent) : 'Agent 仪表盘'} onBack={onBack}
          onRefresh={onRefresh} onOpenSettings={onOpenSettings} />
        {live && (
          <main className={`agent-stage__content${animateContent ? ' is-revealing' : ''}`}>
            {removed && <p className="agent-stage__notice" role="status">已从快照移除</p>}
            {noticeErrors.length > 0 && (
              <div className="agent-stage__notice" role="status">
                {noticeErrors.map((error, index) => <p key={`${error.code}-${index}`}>{detailError(error.code, error.message)}</p>)}
              </div>
            )}
            {agent && podAgent ? (
              <AgentDetail agent={agent} now={podProps.now} removed={removed} group={group} onSelectGroup={onSelectGroup}>
                {instrumentPanels => <AgentPod {...podProps} agent={podAgent} detailLayout instrumentPanels={instrumentPanels}
                  heatmapTokens={meterAgent && heatmapReport?.agentId === meterAgent ? heatmapReport.report : null}
                  historyPoints={canShowReadings || (agent.id === 'workbuddy' && !removed) ? podProps.historyPoints : undefined}
                  historyError={podProps.historyError ? '历史记录暂不可用' : null}
                  tokens={canShowReadings ? podProps.tokens : null}
                  tokenError={canShowReadings ? podProps.tokenError : '当前读数不可用'}
                  periodTokens={canShowReadings ? podProps.periodTokens : null} />}
              </AgentDetail>
            ) : (
              <div className="agent-stage__empty">
                <p>该 agent 当前不在快照中</p>
                <button type="button" className="agent-stage__back" onClick={onBack}>{backLabel}</button>
              </div>
            )}
            <div className="sr-only" aria-live="polite">{announcement}</div>
          </main>
        )}
      </div>
    </section>
  );
}
