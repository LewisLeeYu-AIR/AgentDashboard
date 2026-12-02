import type { AbsoluteMetric, AgentSnapshot, Freshness, HistoryPoint } from '../../../core/types';
import { fullDateTime, usageTone } from '../../lib/status';
import { getFreshness, shouldShowValues } from '../../lib/state';
import type { WorkbuddyCreditHistory } from '../../lib/workbuddy-credits';
import { WorkbuddyCreditChart } from './WorkbuddyCreditChart';
import { SnapshotUsageChart } from './SnapshotUsageChart';

interface CreditsPanelProps {
  agent: AgentSnapshot;
  now: number;
  historyPoints?: readonly HistoryPoint[];
  historyError?: string | null;
  /** 本期周期注记（表头短标签），例如「本期 11/1 起 · 每月滚动 · 还剩 14 天」 */
  cycleNote?: string | null;
  detailHistory?: WorkbuddyCreditHistory;
}

const DAY_MS = 86_400_000;
const WEEK_DAYS = 7;
const WEEKDAY = ['日', '一', '二', '三', '四', '五', '六'];

function dayKey(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function formatCredits(value: number): string {
  if (value >= 10_000) return `${(value / 1_000).toFixed(1)}k`;
  if (value >= 100) return String(Math.round(value));
  if (value <= 0) return '0';
  return value.toFixed(1).replace(/\.0$/, '');
}

function isCredits(agent: AgentSnapshot): agent is AgentSnapshot & { primary: AbsoluteMetric } {
  return agent.primary.kind === 'absolute' && agent.primary.unit === 'point';
}

/**
 * 已用积分面板：按自然日汇总「已用积分」的增量。
 * 积分是累计消耗，只增不减；只有同一口径（threshold 一致）内才累计正向增量，
 * threshold 变化或计数回落都视为新段起点，避免把跨口径的回补算成消耗。
 * 没有历史读数时只报当前累计值与来源，不编造每日分布。
 */
export function CreditsPanel({ agent, now, historyPoints = [], historyError, cycleNote, detailHistory }: CreditsPanelProps) {
  const freshness: Freshness = getFreshness(agent, now);
  const chart = detailHistory && (!detailHistory.source && historyPoints.length && agent.source !== 'mock'
    ? <SnapshotUsageChart agent={agent} now={now} freshness={freshness} historyPoints={historyPoints} historyError={historyError} />
    : <WorkbuddyCreditChart history={detailHistory} note={historyError ?? (freshness === 'expired'
      ? '当前读数已过期' : agent.health !== 'ok' ? '当前读数不可用' : null)} />);
  if (agent.primary.kind === 'ratio' && agent.primary.unit === 'point') {
    const visible = shouldShowValues(agent.health, freshness);
    return <section className="usage-panel tool-usage" aria-label="账户积分概览">
      <div className="usage-panel__header"><span className="usage-panel__title-zh">账户积分</span><span className="usage-panel__meta">服务商读数</span></div>
      <dl className="tool-usage__readings">
        <div><dt>剩余积分</dt><dd>{visible && agent.primary.remaining !== null ? <>{agent.primary.remaining.toFixed(2)} <small className="reading-unit">pt</small></> : '—'}</dd></div>
        <div><dt>套餐总量</dt><dd>{visible && agent.primary.limit !== null ? <>{agent.primary.limit.toFixed(1)} <small className="reading-unit">pt</small></> : '—'}</dd></div>
      </dl>
      <p className="tool-usage__note">{freshness === 'expired' ? '读数已过期，请刷新后查看。' : '账户剩余由服务商直接提供，不从本机消耗反推。'}</p>
      <p className="tool-usage__coverage">本机已用积分与账户剩余的统计范围可能不同，不能直接相减。</p>
      <div className="tool-usage__updated"><span>数据时间</span><time dateTime={agent.fetchedAt}>{fullDateTime(agent.fetchedAt)}</time></div>
      {chart}
    </section>;
  }
  if (agent.health !== 'ok' || freshness !== 'fresh' || !isCredits(agent)) {
    const sync = (
      <>
        <div className="usage-panel__sync-label">
          <span className="usage-panel__sync-zh">{agent.degraded ? '积分来源' : '上次同步'}</span>
          <span className="usage-panel__sync-en">{agent.degraded ? 'CREDITS SOURCE' : 'LAST SYNC'}</span>
        </div>
        <div className="usage-panel__sync-right">
          <time dateTime={agent.fetchedAt}>{fullDateTime(agent.fetchedAt)}</time>
          {agent.health === 'ok' && freshness !== 'fresh' && (
            <span className="usage-panel__hint">{agent.degraded ?? '积分读数暂无更新'}</span>
          )}
        </div>
      </>
    );
    return chart ? <section className="usage-panel"><div className="usage-panel--sync">{sync}</div>{chart}</section>
      : <div className="usage-panel usage-panel--sync">{sync}</div>;
  }

  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const buckets = Array.from({ length: WEEK_DAYS }, (_, index) => {
    const date = new Date(today.getTime() - (WEEK_DAYS - 1 - index) * DAY_MS);
    return { key: dayKey(date), label: `周${WEEKDAY[date.getDay()]}`, usage: 0, points: 0, today: index === WEEK_DAYS - 1 };
  });

  const series = historyPoints.filter((point) => {
    const at = Date.parse(point.fetchedAt);
    return Number.isFinite(at) && at <= now && at >= today.getTime() - (WEEK_DAYS - 1) * DAY_MS
      && point.primary.kind === 'absolute' && point.primary.unit === 'point';
  });
  for (const bucket of buckets) {
    const points = series.filter((point) => dayKey(new Date(point.fetchedAt)) === bucket.key)
      .sort((a, b) => Date.parse(a.fetchedAt) - Date.parse(b.fetchedAt));
    bucket.points = points.length;
    let usage = 0;
    let prev: AbsoluteMetric | null = null;
    for (const point of points) {
      const curr = point.primary;
      if (curr.kind !== 'absolute') { prev = null; continue; }
      // 同口径（threshold 一致）且计数未回落时才累计正向增量；
      // threshold 变化或计数重置都以当前点为新段起点，跨段不连增量。
      if (prev && prev.threshold === curr.threshold && curr.value >= prev.value) {
        usage += curr.value - prev.value;
      }
      prev = curr;
    }
    bucket.usage = usage;
  }

  // 表头右侧只放短注记（周期或来源）；完整来源与扣减明细在 title 里
  const source = agent.degraded?.startsWith('MCP') ? 'MCP'
    : agent.degraded?.startsWith('本机') ? '本机记录' : '累计消耗';
  const meta = cycleNote ?? source;
  const header = (
    <div className="usage-panel__header">
      <span className="usage-panel__title">
        <span className="usage-panel__title-zh">已用积分</span>
        <span className="usage-panel__title-en">CREDITS SPENT · 7D</span>
      </span>
      <span className="usage-panel__meta" title={agent.degraded ?? undefined}>{meta}</span>
    </div>
  );

  const current = agent.primary.value;
  const threshold = agent.primary.threshold;
  const percent = threshold !== null && threshold > 0 ? Math.round((current / threshold) * 100) : null;

  if (chart || series.length < 2) {
    return (
      <div className="usage-panel" aria-label={chart ? '已用积分' : '已用积分，历史记录积累中'}>
        {header}
        <div className="token-panel__total" title={`本周期累计已用 ${current.toFixed(2)} 积分`}>
          <span>已用</span><strong>{formatCredits(current)}</strong><span>pt</span>
        </div>
        {chart ?? <div className="usage-panel__empty">
          {historyError ?? (threshold === null
            ? '未设阈值：在设置中填写本期积分为满量程，表盘才有参考刻度'
            : '暂无历史读数，产生积分消耗后自动积累每日分布')}
        </div>}
        {!chart && <div className="usage-panel__footnote">
          {threshold === null ? '积分只来自数据源，不因缺失显示为零' : `对阈值 ${threshold} pt 已用 ${percent}%`}
        </div>}
      </div>
    );
  }

  const total = buckets.reduce((sum, bucket) => sum + bucket.usage, 0);
  const max = Math.max(1, ...buckets.map((bucket) => bucket.usage));
  const tone = usageTone(agent, now);
  const daysWithData = buckets.filter((bucket) => bucket.points > 0).length;

  return (
    <div className={`usage-panel usage-panel--${tone}`} aria-label="已用积分，按天汇总历史读数"
      title="按天汇总最近 7 天已用积分的增量；无读数的日期留空">
      {header}
      <div className="usage-panel__window">
        <span>{buckets[0].key.slice(5).replace('-', '/')} – {buckets[WEEK_DAYS - 1].key.slice(5).replace('-', '/')}</span>
        <span>{percent === null ? '未设阈值' : `对阈值 ${percent}%`}</span>
      </div>
      <div className="token-panel__total" title={`近 7 天增量 ${total.toFixed(2)} 积分，累计已用 ${current.toFixed(2)} 积分`}>
        <span>近 7 天</span><strong>{formatCredits(total)}</strong><span>pt</span>
      </div>
      <div className="usage-panel__plot">
        {buckets.map((bucket) => {
          const tooltip = bucket.points === 0
            ? `${bucket.key}：暂无读数`
            : `${bucket.key}：消耗 ${bucket.usage.toFixed(2)} 积分 · ${bucket.points} 条读数`;
          return (
            <div key={bucket.key} className={`usage-panel__col ${bucket.today ? 'usage-panel__col--today' : ''}`}
              title={tooltip} aria-label={tooltip}>
              <span className="usage-panel__value">{bucket.usage > 0 ? formatCredits(bucket.usage) : ''}</span>
              <div className="usage-panel__track">
                {bucket.usage > 0 && <div className="usage-panel__bar" style={{ height: `${(bucket.usage / max) * 100}%` }} />}
              </div>
              <span className="usage-panel__day">{bucket.label}</span>
            </div>
          );
        })}
      </div>
      <div className="usage-panel__footnote">按天汇总已用积分增量 · {daysWithData} 天有读数 · 无读数日期留空</div>
    </div>
  );
}
