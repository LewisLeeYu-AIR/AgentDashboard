import type { AgentSnapshot, Freshness, HistoryPoint } from '../../../core/types';
import { snapshotWeek } from '../../lib/snapshot-week';
import { DailyBars } from './DailyBars';

export function SnapshotUsageChart({ agent, now, historyPoints, freshness, historyError }: {
  agent: AgentSnapshot; now: number; historyPoints?: readonly HistoryPoint[];
  freshness: Freshness; historyError?: string | null;
}) {
  const available = agent.health === 'ok' && freshness !== 'expired' && agent.hasReading !== false;
  const { days, unit } = snapshotWeek(agent, now, available ? historyPoints ?? [] : []);
  const note = historyError ?? (agent.source === 'mock' ? '演示来源，暂无历史记录'
    : !available ? '当前读数不可用' : days.every(d => d.value === null) ? '同日可比较的快照不足' : null);
  const chart = <>
    <div className="usage-panel__header"><span className="usage-panel__title-zh" title={note ?? undefined}>近 7 天用量</span></div>
    <DailyBars days={days} unit={unit} format={value => value.toLocaleString('zh-CN', { notation: 'compact', maximumSignificantDigits: 3 })} />
    {agent.id === 'claude-code' && (
      <dl className="tool-usage__readings">
        <div><dt>近 7 天有记录</dt><dd>{historyError || !available ? '—' : days.filter(day => day.value !== null).length + ' / 7 天'}</dd></div>
        {agent.primary.kind === 'absolute' && (agent.primary.unit === 'cny' || agent.primary.unit === 'usd') &&
          <div><dt>账户余额</dt><dd>{available ? unit + agent.primary.value.toFixed(2) : '—'}</dd></div>}
        <div><dt>本机 Token{agent.burn && ' · ' + ({ day: '今日', week: '本周', window: '当前窗口' }[agent.burn.period])}</dt>
          <dd>{!available ? '—' : agent.burn ? agent.burn.value.toLocaleString('zh-CN') : '暂无记录'}</dd></div>
      </dl>
    )}
    {historyError && <div className="token-panel__notice" role="status">{historyError}</div>}
  </>;
  // Claude Code 的图表独占用量面板，直接使用详情页的标准柱高。
  return agent.id === 'claude-code' ? chart : <div className="credit-usage-chart" aria-label="近 7 天用量">{chart}</div>;
}
