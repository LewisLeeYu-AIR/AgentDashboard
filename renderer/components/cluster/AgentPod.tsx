import { SnapshotUsageChart } from './SnapshotUsageChart';
import type { AgentSnapshot, HistoryPoint, TokenCounterPeriod } from '../../../core/types';
import { QUOTA_TOOL_ID } from '../../../core/quota-sources';
import { useState, type ReactNode } from 'react';
import type { BootPhase } from '../../hooks/useStartupSelfTest';
import { metricAria } from '../../lib/format';
import { getFreshness, quotaTone, shouldShowValues, timeRatio } from '../../lib/state';
import { agentAccent, podStatus } from '../../lib/status';
import { workbuddyCreditHistory } from '../../lib/workbuddy-credits';
import { AgentIcon } from './AgentIcon';
import { openAgentWindow } from '../../lib/agent-window';
import { Annunciator } from './Annunciator';
import { ArcDial } from './ArcDial';
import { BalanceDial } from './BalanceDial';
import { CreditsPanel } from './CreditsPanel';
import { LcdPanel } from './LcdPanel';
import { StatusPill } from './StatusPill';
import { UsagePanel } from './UsagePanel';
import { TokenPanel } from './TokenPanel';
import { TokenHeatmap } from './TokenHeatmap';
import { UsageHeatmap } from './UsageHeatmap';
import { ToolUsagePanel } from './ToolUsagePanel';
import { presentAgent, toolName } from '../../lib/agent-presentation';
import type { TokenReport } from '../../../core/token-meter/types';
import { selectedTokenBurn, selectTokenGroup, tokenGroups, type PeriodTokenReports } from '../../../core/token-meter/presentation';
import { TOKEN_HISTORY_DAYS } from '../../../core/token-meter/periods';
import { snapshotHistoryDays } from '../../lib/snapshot-week';

interface AgentPodProps {
  agent: AgentSnapshot;
  detailLayout?: boolean;
  instrumentPanels?: ReactNode;
  heatmapTokens?: TokenReport | null;
  now: number;
  bootPhase: BootPhase;
  selfTesting: boolean;
  tokenCounterPeriod?: TokenCounterPeriod;
  historyPoints?: readonly HistoryPoint[];
  historyError?: string | null;
  tokens?: TokenReport | null;
  tokenError?: string | null;
  periodTokens?: PeriodTokenReports | null;
}

const healthLabels = {
  ok: 'OK',
  'auth-required': '需登录',
  unreachable: '离线',
  'no-data': '无数据',
};

export function AgentPod({ agent: inputAgent, detailLayout = false, instrumentPanels, heatmapTokens, now, bootPhase, selfTesting, tokenCounterPeriod, historyPoints, historyError, tokens, tokenError, periodTokens }: AgentPodProps) {
  const agent = presentAgent(inputAgent);
  const customQuota = agent.toolId === QUOTA_TOOL_ID;
  const [selectedScope, setSelectedScope] = useState('');
  const groups = tokens ? tokenGroups(tokens, agent.id) : [];
  const selectedGroup = selectTokenGroup(groups, selectedScope, agent.id, tokenCounterPeriod ?? 'auto', periodTokens);
  // 积分卡没有窗口概念：LCD 的 burn 只报已用积分累计，不按 Token 周期切
  const credits = !customQuota && agent.primary.kind === 'absolute' && agent.primary.unit === 'point'
    && agent.source !== 'mock' && agent.health === 'ok';
  const creditAccount = agent.primary.kind === 'ratio' && agent.primary.unit === 'point' && agent.source !== 'mock';
  const detailCredits = detailLayout && agent.id === 'workbuddy'
    ? workbuddyCreditHistory(agent.source === 'mock' ? [] : historyPoints ?? [], now, agent.creditUsage) : undefined;
  const metered = ['codex', 'zcode'].includes(agent.id) && agent.source !== 'mock';
  // 积分卡左栏已显示「已用积分」，右栏沿用 burn 展示同一读数；窗口不按 Token 周期切
  const lcdAgent = credits ? { ...agent,
    burn: { kind: 'counter' as const, value: agent.primary.kind === 'absolute' ? agent.primary.value : 0,
      unit: 'token' as const, period: 'day' as const, periodStart: agent.fetchedAt },
    burnNote: agent.degraded ?? '累计已用积分；不推断剩余与上限',
  } : metered ? { ...agent,
    burn: selectedTokenBurn(agent.id, selectedGroup?.key ?? '', tokenCounterPeriod ?? 'auto', periodTokens),
    burnNote: tokenCounterPeriod === 'window' && agent.id === 'codex' ? '额度窗口范围未确认，请选择今日或本周'
      : `本机已报告小计 · ${selectedGroup?.scope.planRef ?? selectedGroup?.scope.providerId ?? '暂无记录'}；与下方选定主体一致，不代表完整账户用量`,
  } : agent;
  const freshness = getFreshness(agent, now);
  const dialHealth = agent.hasReading === false && agent.health === 'unreachable' ? 'no-data' : agent.health;
  const visible = shouldShowValues(agent.health, freshness);
  const tone = quotaTone(agent.primary, timeRatio(agent.primary, now));
  const toneAria = tone === 'danger' ? '，额度紧张' : tone === 'warning' ? '，超额消耗' : '';
  const primaryAria = visible ? `${metricAria(agent.primary)}${toneAria}` : agent.health === 'ok' ? '主读数已过期' : healthLabels[agent.health];
  const accent = agentAccent(agent.id);
  const instruments = (
    <>
      <div className="agent-pod__status">
        <StatusPill status={podStatus(agent, freshness, now)} />
      </div>

      <div className="agent-pod__cluster">
        {agent.primary.kind === 'absolute'
          ? <BalanceDial metric={agent.primary} health={dialHealth} freshness={freshness} now={now} bootPhase={bootPhase} />
          : <ArcDial metric={agent.primary} health={dialHealth} freshness={freshness} now={now} bootPhase={bootPhase} />}
      </div>

      <LcdPanel agent={lcdAgent} freshness={freshness} now={now} tokenCounterPeriod={tokenCounterPeriod} />
    </>
  );

  const lights = <Annunciator agent={agent} freshness={freshness} now={now} selfTesting={selfTesting} />;
  const snapshotChart = detailLayout && <SnapshotUsageChart agent={agent} now={now} freshness={freshness}
    historyPoints={historyPoints} historyError={historyError} />;
  const useTokenChart = metered && (!detailLayout || groups.length > 0 || !historyPoints?.length
    || !tokens || tokenError || tokens.coverage === 'warming');
  const snapshotAvailable = agent.health === 'ok' && freshness !== 'expired' && agent.hasReading !== false && agent.source !== 'mock';
  const snapshotHeatmap = detailLayout && !customQuota && !detailCredits && !useTokenChart && snapshotAvailable && historyPoints?.length
    ? snapshotHistoryDays(agent, now, historyPoints, TOKEN_HISTORY_DAYS).days : null;
  const hasSnapshotHeatmap = Boolean(snapshotHeatmap?.some((day) => day.value !== null));
  return (
    <article
      className={`agent-pod agent-pod--${agent.health} agent-pod--${freshness} agent-pod--accent-${accent} ${selfTesting ? 'is-self-testing' : ''}`}
      aria-label={`${agent.name}，${primaryAria}`}
      tabIndex={0}
      onClick={detailLayout ? undefined : event => {
        if ((event.target as Element).closest('button, a, input, select, textarea, [role="slider"]')) return;
        if (!window.getSelection()?.toString()) openAgentWindow(agent, event.currentTarget);
      }}
    >
      <header className="agent-pod__header">
        {!detailLayout && <AgentIcon id={agent.id} name={agent.name} relief />}
        <h2 className="agent-pod__identity" title={agent.name}>
          {detailLayout ? <AgentIcon id={agent.id} name={agent.name} /> :
            <button type="button" className="pod-detail-link" aria-label={`在新窗口打开 ${toolName(agent)} 详情`}
              onClick={event => openAgentWindow(agent, event.currentTarget)}>
              <AgentIcon id={agent.id} name={agent.name} />
            </button>}
          <span className="agent-pod__names">
            <span className="agent-pod__name">{toolName(agent)}</span>
            <span className="agent-pod__provider">{agent.providerName ?? (agent.toolId ? '未识别服务商'
              : agent.primary.kind === 'ratio' && agent.primary.unit === 'point' ? '账户积分 · 服务商读数'
                : agent.primary.unit === 'point' ? '积分与本机用量' : '额度与本机用量')}</span>
          </span>
        </h2>
        <span className={`health-badge health-badge--${agent.source === 'mock' ? 'no-data' : agent.health}`}
          aria-label={agent.source === 'mock' ? `${agent.name} 数据来源：演示` : undefined}
          title={agent.source === 'mock' ? '演示读数不代表实际账户额度' : undefined}>
          <span className="health-badge__dot" />
          {agent.source === 'mock' ? 'DEMO' : customQuota && agent.health === 'auth-required' ? '凭据异常' : healthLabels[agent.health]}
        </span>
      </header>

      {detailLayout ? <div className="agent-pod__detail-instruments">{instruments}{instrumentPanels && <>{lights}{instrumentPanels}</>}</div> : instruments}
      {agent.toolId ? <ToolUsagePanel agent={agent} freshness={freshness}>{snapshotChart}</ToolUsagePanel> : detailCredits || (!detailLayout && (credits || creditAccount))
        ? <CreditsPanel agent={agent} now={now} historyPoints={historyPoints} historyError={historyError} detailHistory={detailCredits}
          cycleNote={'cycleNote' in agent ? (agent.cycleNote as string | null) : null} />
        : useTokenChart
          ? <TokenPanel agentId={agent.id} report={tokens} error={tokenError} showPrecision={detailLayout} detailNow={detailLayout ? now : undefined}
            selectedScope={selectedGroup?.key} onScopeChange={setSelectedScope} />
          : detailLayout ? <section className="usage-panel">{snapshotChart}</section>
          : <UsagePanel agent={agent} freshness={freshness} now={now} historyPoints={historyPoints} historyError={historyError} />}
      {detailLayout && !customQuota && (detailCredits ? <UsageHeatmap unit="积分" days={detailCredits.days} />
        : hasSnapshotHeatmap && snapshotHeatmap ? <UsageHeatmap unit="用量" days={snapshotHeatmap} />
        : <TokenHeatmap agentId={agent.id} report={heatmapTokens} now={now} scopeKey={selectedGroup?.key ?? selectedScope} />)}
      {!instrumentPanels && lights}
    </article>
  );
}
