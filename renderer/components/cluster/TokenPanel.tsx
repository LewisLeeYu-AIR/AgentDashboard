import { DailyBars } from './DailyBars';
import { weekDates } from '../../lib/snapshot-week';
import { useState } from 'react';
import type { TokenReport } from '../../../core/token-meter/types';
import { tokenGroups } from '../../../core/token-meter/presentation';
import { compactNumber } from '../../lib/format';

interface Props { agentId: string; report?: TokenReport | null; error?: string | null; showPrecision?: boolean; detailNow?: number;
  selectedScope?: string; onScopeChange?: (scope: string) => void }
const format = (value: number | null) => {
  if (value === null) return '—';
  const compact = compactNumber(value);
  return `${compact.value}${compact.unit}`;
};

export function TokenPanel({ agentId, report, error, showPrecision, detailNow, selectedScope, onScopeChange }: Props) {
  const [selected, setSelected] = useState('');
  const groups = report ? tokenGroups(report, agentId) : [];
  const group = groups.find((g) => g.key === (selectedScope ?? selected)) ?? groups[0];
  const warming = report?.coverage === 'warming';
  const total = group?.reported.totalTokens;
  const totalReading = total == null ? null : compactNumber(total);
  const warning = error ?? (!report ? '正在读取本机 Token 记录' : warming ? '正在回填本机 Token 记录'
    : report?.issues.length ? '部分记录暂不可读，当前显示已知小计' : null);
  const recorded = group?.daily ?? [];
  const days = detailNow === undefined ? recorded.map(d => ({ date: d.date, value: d.tokens }))
    : weekDates(detailNow, report?.range.timeZone).map(date => ({
      date, value: recorded.find(d => d.date === date)?.tokens ?? null,
    }));
  const plot = <DailyBars days={days} unit="Token" format={format}
    describe={value => `已报告 ${value.toLocaleString()} Token`} />;
  const label = (scope: typeof groups[number]['scope']) => `${scope.planRef ?? scope.providerId}${scope.accountRef ? ` · ${scope.accountRef.slice(0, 6)}` : ' · 账户未确认'}${scope.isolationKey ? ` · 独立会话 ${scope.isolationKey.slice(0, 6)}` : ''}`;

  return (
    <section className="usage-panel token-panel" aria-label={`${agentId} 近 7 天 Token 用量`}>
      <div className="usage-panel__header">
        <span className="usage-panel__title"><span className="usage-panel__title-zh">近 7 天 Token</span>
          {detailNow === undefined && <span className="usage-panel__title-en">LOCAL REPORTED USAGE</span>}</span>
        {detailNow === undefined && <span className="usage-panel__meta">{!report ? '读取中' : warming ? '回填中' : '本机 · 部分覆盖'}</span>}
        {showPrecision && group && <span className="token-chart__subtitle token-chart__subtitle--precision">精确用量 · 近 7 天</span>}
      </div>
      {detailNow === undefined && (groups.length > 1 ? (
        <select className="token-panel__scope" aria-label={`${agentId} Token 计量主体`}
          value={group?.key ?? ''} onChange={(event) => { setSelected(event.target.value); onScopeChange?.(event.target.value); }}>
          {groups.map((entry) => <option key={entry.key} value={entry.key}>{label(entry.scope)}</option>)}
        </select>
      ) : group ? <div className="token-panel__scope-label" title={label(group.scope)}>{label(group.scope)}</div> : null)}
      {!group && detailNow !== undefined && plot}
      {!group ? <div className="usage-panel__empty">{warning ?? '此范围暂无可统计的 Token 记录'}</div> : <>
        <div className="token-panel__total" title={String(group.reported.totalTokens ?? '未知')}>
          <span>已报告</span><strong>{totalReading?.value ?? '—'}<small className="reading-unit">{totalReading?.unit}</small></strong><span>tok</span>
        </div>
        {plot}
        <details className="token-panel__details">
          <summary>输入 {format(group.reported.inputTokens)} · 输出 {format(group.reported.outputTokens)}</summary>
          <div>缓存输入 {format(group.reported.cachedInputTokens)} · 推理输出 {format(group.reported.reasoningOutputTokens)}</div>
          <div>缓存和推理属于对应输入、输出分项，已包含在总量内。</div>
          <div>{group.models.join('、') || '模型未记录'}</div>
          <div>{report?.range.from} 至 {report?.range.to} · {report?.range.timeZone}</div>
        </details>
        {(group.unknownUsageRecords > 0 || group.issues.length > 0) && <div className="token-panel__notice">
          {group.unknownUsageRecords > 0 ? `${group.unknownUsageRecords} 条记录用量未知；` : ''}
          {group.unallocatedTokens > 0 ? '部分用量无法定位到此周期或日期；' : ''}
          {group.scope.isolationKey ? '会话包含关系未确认，单独展示；' : ''}当前为已知小计
        </div>}
      </>}
      {group && warning && <div className="token-panel__notice" role="status">{warning}</div>}
      {detailNow === undefined && <div className="usage-panel__footnote">仅本机记录 · 不代表完整账户用量 · 无记录日期留空</div>}
    </section>
  );
}
