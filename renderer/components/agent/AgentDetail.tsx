import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { AgentSnapshot } from '../../../core/types';
import type { AntigravityQuotaGroup } from '../../../core/antigravity-quota';
import { isLaunchTool } from '../../../core/agent-launch-contract';
import { dateKey } from '../../../core/token-meter/periods';
import {
  detailDuration, detailEligibility, detailNote, detailSource, detailTimestamp, detailWindowLabel,
  presentDetailStatus, UNKNOWN_DETAIL,
} from '../../lib/agent-detail';
import { resetVisualState, weeklyQuota } from '../../lib/state';
import { fullDateTime, type PodStatusTone } from '../../lib/status';
import { resetCounts } from '../cluster/ResetPanel';
import { AgentLaunch } from './AgentLaunch';
import { AgentNewsPanel } from './AgentNewsPanel';

interface AgentDetailProps {
  agent: AgentSnapshot;
  now: number;
  removed: boolean;
  group?: AntigravityQuotaGroup;
  onSelectGroup?: (name: string) => void;
  children: (instrumentPanels?: ReactNode) => ReactNode;
}

function DetailDate({ value }: { value: string | null }) {
  return value ? <time dateTime={value}>{fullDateTime(value).slice(0, 16)}</time> : UNKNOWN_DETAIL;
}

function LocalClock() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const iso = new Date(now).toISOString();
  return <time dateTime={iso}>{fullDateTime(iso)}</time>;
}

function PeriodDate({ value }: { value: string | null }) {
  if (!value) return UNKNOWN_DETAIL;
  const [date, clock] = fullDateTime(value).slice(0, 16).split(' ');
  return <time className="period-table__date" dateTime={value}><span>{date}</span>{' '}<span>{clock}</span></time>;
}

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return <div className="agent-detail__row"><dt>{label}</dt><dd>{children}</dd></div>;
}

function DetailPanel({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section className="agent-detail__panel" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {children}
    </section>
  );
}

function DetailBadge({ tone, children }: { tone: PodStatusTone; children: ReactNode }) {
  return <span className="agent-detail__badge" data-tone={tone}><i aria-hidden="true" />{children}</span>;
}


const wideQuery = '(min-width: 1280px)';
function subscribeWide(onChange: () => void) {
  const query = window.matchMedia(wideQuery);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}

export function AgentDetail({ agent, now, removed, children, group, onSelectGroup }: AgentDetailProps) {
  const wide = useSyncExternalStore(subscribeWide, () => window.matchMedia(wideQuery).matches, () => false);
  const toolId = agent.toolId ?? agent.id;
  const launchTool = !removed && isLaunchTool(toolId) ? toolId : null;
  const launchUnderReset = launchTool === 'zcode' || launchTool === 'codex';
  const status = presentDetailStatus(agent, now, removed);
  const source = detailSource(agent);
  const quotaWindow = agent.primary.kind === 'ratio' ? agent.primary : null;
  const weekly = weeklyQuota(agent);
  const periodWindows = quotaWindow && (quotaWindow.window.kind === 'monthly'
    || (quotaWindow.window.durationMs ?? 0) > 0 || detailTimestamp(quotaWindow.window.startsAt)
    || detailTimestamp(quotaWindow.resetsAt)) ? [quotaWindow] : [];
  if (weekly && weekly !== quotaWindow) periodWindows.push(weekly);
  const { detailReadable, demo } = status;
  const reset = detailReadable && !demo ? detailEligibility(agent, now) : null;
  const resetDates = detailReadable && !demo && Array.isArray(agent.resetStatus?.fiveHourExpiresAt)
    && Array.isArray(agent.resetStatus?.weeklyExpiresAt) ? resetCounts(agent, now) : null;
  const supportsReset = !demo && (agent.id === 'zcode' || Boolean(agent.reset || agent.resetStatus));
  const resetState = resetVisualState(reset, now);
  const resetLabel = reset ? resetState.state === 'empty' ? '次数已用完'
    : resetState.state === 'available' ? '可主动重置' : '当前不可重置'
    : resetDates ? '已同步重置卡' : supportsReset ? '暂不可读' : '未提供';
  const coverage = demo ? '仅用于演示，不代表实际账户额度。'
    : detailNote(agent.burnNote) ?? (agent.id === 'codex' || agent.id === 'zcode'
      ? 'Token 统计覆盖本机采集记录，不代表完整账单。' : '覆盖当前 Agent 的数据源。');
  const reason = removed ? '当前快照已不包含此 Agent。'
    : demo || !agent.degraded ? null : detailNote(agent.degraded) ?? '数据源提供了补充说明，具体原因未确认。';
  const resetNote = resetDates ? '使用条件以 Z Code 的实际权益为准。'
    : detailReadable && agent.reset && !reset ? '等待刷新后确认剩余次数。'
    : detailNote(agent.resetStatus?.note) ?? (agent.resetStatus?.health === 'ok'
      ? '重置卡数据已过期或暂不可读，等待同步。' : '数据源暂未返回可用的重置资格。');
  const reward = agent.workbuddyDailyReward;
  const checkedAt = reward ? Date.parse(reward.checkedAt) : NaN;
  const dailyReward = !demo && !removed && Number.isFinite(checkedAt) && checkedAt <= now
    && dateKey(checkedAt, 'Asia/Shanghai') === dateKey(now, 'Asia/Shanghai') ? reward : undefined;
  const contextPanel = (
    <aside className="agent-detail__rail agent-detail__panel" aria-labelledby="agent-context-title">
      <h2 id="agent-context-title">当前数据</h2>
      <DetailBadge tone={status.tone}>{status.label}</DetailBadge>
      <dl>
        {group && <DetailRow label="模型组">
          <select aria-label="模型组" value={group.name} disabled={removed} onChange={event => onSelectGroup?.(event.target.value)}>
            {agent.quotaGroups?.map(item => <option key={item.name}>{item.name}</option>)}
          </select>
        </DetailRow>}
        <DetailRow label="来源">{source}</DetailRow>
        <DetailRow label="额度周期">{quotaWindow ? detailWindowLabel(quotaWindow) : UNKNOWN_DETAIL}</DetailRow>
        <DetailRow label="重置资格">{resetLabel}</DetailRow>
      </dl>
    </aside>
  );
  const groupMetadataFresh = !removed && (agent.health === 'ok' || agent.health === 'no-data')
    && now - Date.parse(agent.fetchedAt) <= 3_600_000;
  const periods = group ? (['fiveHour', 'weekly'] as const).flatMap(kind => {
    const bucket = group[kind];
    if (!bucket) return [];
    const end = groupMetadataFresh ? detailTimestamp(bucket.resetsAt) : null;
    const ended = end !== null && Date.parse(end) <= now;
    return [{ title: kind === 'fiveHour' ? '5 小时窗口' : '周额度',
      remaining: !groupMetadataFresh || bucket.remainingFraction === null ? UNKNOWN_DETAIL
        : ended ? '待更新' : `${Math.round(bucket.remainingFraction * 100)}%`,
      duration: kind === 'fiveHour' ? '5 小时' : '7 天', start: null, end, ended }];
  }) : periodWindows.map(metric => {
    const end = detailReadable ? detailTimestamp(metric.resetsAt) : null;
    const ended = end !== null && Date.parse(end) <= now;
    return {
      title: metric === weekly ? '周额度' : detailWindowLabel(metric),
      remaining: detailReadable && !ended ? `${Math.round(metric.ratio * 100)}%` : '待更新',
      duration: detailReadable && metric.window.durationMs && metric.window.durationMs > 0
        ? detailDuration(metric.window.durationMs) : UNKNOWN_DETAIL,
      start: detailReadable ? detailTimestamp(metric.window.startsAt) : null,
      end, ended,
    };
  });
  const periodPanel = (
    <DetailPanel id="agent-period-title" title={periods.length ? '周期与回血' : '刷新时间'}>
      {periods.length > 0 ? <table className="period-table" aria-labelledby="agent-period-title">
        <thead><tr>
          <th scope="col">额度周期</th>
          {periods.map(period => <th scope="col" key={period.title}>{period.title}</th>)}
        </tr></thead>
        <tbody>
          <tr>
            <th scope="row">{detailReadable && status.freshness === 'stale' ? '上次剩余' : '剩余额度'}</th>
            {periods.map(period => <td key={period.title}><strong>{period.remaining}</strong></td>)}
          </tr>
          <tr><th scope="row">窗口长度</th>{periods.map(period => <td key={period.title}>{period.duration}</td>)}</tr>
          <tr><th scope="row">周期起点</th>{periods.map(period => <td key={period.title}><PeriodDate value={period.start} /></td>)}</tr>
          <tr><th scope="row">回血时间</th>{periods.map(period => <td key={period.title}><PeriodDate value={period.end} /></td>)}</tr>
          {periods.some(period => period.ended) && <tr>
            <th scope="row">周期状态</th>
            {periods.map(period => <td key={period.title}>{period.ended ? '等待同步新周期' : UNKNOWN_DETAIL}</td>)}
          </tr>}
        </tbody>
      </table> : <dl>
        <DetailRow label="最近更新">
          {agent.hasReading !== false && agent.health !== 'no-data' && status.timestamp
            ? <time dateTime={status.timestamp}>{fullDateTime(status.timestamp)}</time> : '等待读数'}
        </DetailRow>
        <DetailRow label="实时时间"><LocalClock /></DetailRow>
      </dl>}
    </DetailPanel>
  );

  return (
    <div className={`agent-detail${demo ? ' agent-detail--demo' : ''}`}>
      <div className="agent-detail__hero">
        {children(wide ? <>{contextPanel}{periodPanel}</> : undefined)}
        {!wide && contextPanel}
      </div>

      <div className="agent-detail__sections">
        <div className="agent-detail__reports">
          <DetailPanel id="agent-trust-title" title="数据可信度">
            <dl>
              <DetailRow label="来源">{source}</DetailRow>
              <DetailRow label="数据时间"><DetailDate value={detailReadable || (group && groupMetadataFresh) ? status.timestamp : null} /></DetailRow>
              {agent.refreshIntervalSec != null && (
                <DetailRow label="积分查询周期">{detailDuration(agent.refreshIntervalSec * 1000)}</DetailRow>
              )}
              <DetailRow label="覆盖范围">{coverage}</DetailRow>
              {agent.id === 'workbuddy' && quotaWindow?.unit === 'point' && <DetailRow label="套餐总量">
                {detailReadable && quotaWindow.limit !== null ? `${quotaWindow.limit} 积分` : UNKNOWN_DETAIL}
              </DetailRow>}
              {reason && <DetailRow label="采集说明">{reason}</DetailRow>}
            </dl>
          </DetailPanel>

          {isLaunchTool(toolId) && <AgentNewsPanel key={toolId} tool={toolId} />}
        </div>
        <div className="agent-detail__actions">
          {launchTool && !launchUnderReset && launchTool !== 'workbuddy' && <AgentLaunch tool={launchTool} placement="rail" />}

          {agent.id === 'workbuddy' && (
            <DetailPanel id="agent-daily-credit-title" title={dailyReward ? `每日 ${dailyReward.amount} 积分领取` : '每日积分领取'}>
              <dl>
                <DetailRow label="今日领取">
                  <span className="agent-detail__claim">
                    <strong>{dailyReward ? dailyReward.claimed ? '1/1' : '0/1' : UNKNOWN_DETAIL}</strong>
                    <DetailBadge tone={dailyReward?.claimed ? 'ok' : 'muted'}>
                      {dailyReward ? dailyReward.claimed ? '已领取' : '未领取' : '待同步'}
                    </DetailBadge>
                  </span>
                </DetailRow>
              </dl>
              {launchTool === 'workbuddy' && <AgentLaunch tool={launchTool} placement="reward" />}
            </DetailPanel>
          )}

          {(supportsReset || launchUnderReset) && (
            <DetailPanel id="agent-reset-title" title="重置资格详情">
              <dl>
                <DetailRow label="当前资格">{supportsReset ? resetLabel : '暂未获取重置资格'}</DetailRow>
                {reset && <>
                  <DetailRow label="剩余次数"><strong>{reset.count} 次</strong></DetailRow>
                  <DetailRow label="权益到期"><DetailDate value={detailTimestamp(reset.expiresAt)} /></DetailRow>
                  {reset.expiresAt && Date.parse(reset.expiresAt) > now && (
                    <DetailRow label="距到期">{detailDuration(Date.parse(reset.expiresAt) - now)}</DetailRow>
                  )}
                </>}
                {supportsReset && agent.id === 'zcode' && <>
                  <DetailRow label="5 小时重置卡">{resetDates ? `${resetDates.fiveHour.length} 次` : UNKNOWN_DETAIL}</DetailRow>
                  <DetailRow label="每周重置卡">{resetDates ? `${resetDates.weekly.length} 次` : UNKNOWN_DETAIL}</DetailRow>
                </>}
              </dl>
              {resetDates && (resetDates.fiveHour.length + resetDates.weekly.length > 0) && (
                <details className="agent-detail__disclosure">
                  <summary>查看重置卡到期时间</summary>
                  {([['5 小时重置卡', resetDates.fiveHour], ['每周重置卡', resetDates.weekly]] as const)
                    .filter(([, dates]) => dates.length > 0).map(([label, dates]) => (
                      <div key={label}>
                        <h3>{label}</h3>
                        <ul>{dates.map((at, index) => (
                          <li key={`${at}-${index}`}><DetailDate value={detailTimestamp(at)} /> · {detailDuration(Date.parse(at) - now)}后到期</li>
                        ))}</ul>
                      </div>
                    ))}
                </details>
              )}
              {supportsReset && (!reset || agent.id === 'zcode') && <p className="agent-detail__note">{resetNote}</p>}
              {launchUnderReset && <AgentLaunch tool={launchTool} placement="reset" />}
            </DetailPanel>
          )}
        </div>
      </div>
      {!wide && periodPanel}
    </div>
  );
}
