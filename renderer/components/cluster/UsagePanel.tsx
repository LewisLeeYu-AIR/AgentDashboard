import type { AgentSnapshot, Freshness, HistoryPoint, Metric } from '../../../core/types';
import { compactNumber, unitLabel } from '../../lib/format';
import { fullDateTime, usageTone } from '../../lib/status';

interface UsagePanelProps {
  agent: AgentSnapshot;
  freshness: Freshness;
  now: number;
  historyPoints?: readonly HistoryPoint[];
  historyError?: string | null;
}

const DAY_MS = 86_400_000;
const WEEK_DAYS = 7;
const WEEKDAY = ['日', '一', '二', '三', '四', '五', '六'];

/** 只取与当前主指标口径一致的历史点，避免把另一类账本的前后读数混在一起。 */
function matches(agent: AgentSnapshot, point: HistoryPoint): boolean {
  const current = agent.primary;
  if (point.primary.kind !== current.kind || point.primary.unit !== current.unit) return false;
  if (point.primary.kind === 'ratio' && current.kind === 'ratio'
    && point.primary.window.kind !== current.window.kind) return false;
  const tokenPeriod = current.unit === 'token'
    ? current.kind === 'counter' ? current.period : agent.burn?.period ?? null : null;
  return point.tokenPeriod === tokenPeriod;
}

/**
 * 读数中可度量的量：递增型（token 计数器＝累计消耗）或递减型（余量 / 余额）。
 * 只有比例、没有绝对剩余值时，用「剩余百分比」表示用量（单位：百分点）。
 */
function quantity(metric: Metric): { value: number; rising: boolean; unit: string } | null {
  if (metric.kind === 'counter') {
    return { value: metric.value, rising: true, unit: 'tok' };
  }
  if (metric.kind === 'absolute') {
    return { value: metric.value, rising: false, unit: unitLabel(metric.unit) };
  }
  if (metric.remaining !== null) {
    return { value: metric.remaining, rising: false, unit: unitLabel(metric.unit) };
  }
  return { value: metric.ratio * 100, rising: false, unit: '%' };
}

function formatUsage(value: number): string {
  if (value >= 1_000) {
    const compact = compactNumber(value);
    return `${compact.value}${compact.unit}`;
  }
  if (value >= 10) return String(Math.round(value));
  if (value <= 0) return '0';
  return value.toFixed(1).replace(/\.0$/, '');
}

function dayKey(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

interface DayBucket {
  key: string;
  label: string;
  usage: number;
  points: number;
  today: boolean;
}

/** 一周用量：按自然日汇总真实历史读数的消耗增量，无数据的日期留空，不编造数值。 */
export function UsagePanel({ agent, freshness, now, historyPoints = [], historyError }: UsagePanelProps) {
  // 非新鲜 / 异常状态：不画柱状图，只说明数据源状态与最后同步时间。
  if (agent.health !== 'ok' || freshness !== 'fresh') {
    return (
      <div className="usage-panel usage-panel--sync">
        <div className="usage-panel__sync-label">
          <span className="usage-panel__sync-zh">上次同步</span>
          <span className="usage-panel__sync-en">LAST SYNC</span>
        </div>
        <div className="usage-panel__sync-right">
          <time dateTime={agent.fetchedAt}>{fullDateTime(agent.fetchedAt)}</time>
          {freshness !== 'fresh' && (
            <span className="usage-panel__hint">数据源无新事件，产生用量后自动更新</span>
          )}
        </div>
      </div>
    );
  }

  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const buckets: DayBucket[] = Array.from({ length: WEEK_DAYS }, (_, index) => {
    const date = new Date(today.getTime() - (WEEK_DAYS - 1 - index) * DAY_MS);
    return {
      key: dayKey(date),
      label: `周${WEEKDAY[date.getDay()]}`,
      usage: 0,
      points: 0,
      today: index === WEEK_DAYS - 1,
    };
  });

  let start = historyPoints.length;
  while (start > 0 && matches(agent, historyPoints[start - 1])) start -= 1;
  const series = historyPoints.slice(start).filter((point) => {
    const at = Date.parse(point.fetchedAt);
    return Number.isFinite(at) && at <= now && at >= today.getTime() - (WEEK_DAYS - 1) * DAY_MS;
  });

  const byDay = new Map<string, HistoryPoint[]>();
  for (const point of series) {
    const key = dayKey(new Date(point.fetchedAt));
    const list = byDay.get(key) ?? [];
    list.push(point);
    byDay.set(key, list);
  }
  for (const bucket of buckets) {
    const points = (byDay.get(bucket.key) ?? [])
      .sort((a, b) => Date.parse(a.fetchedAt) - Date.parse(b.fetchedAt));
    bucket.points = points.length;
    let usage = 0;
    for (let index = 1; index < points.length; index += 1) {
      const prev = quantity(points[index - 1].primary);
      const curr = quantity(points[index].primary);
      if (!prev || !curr) continue;
      const delta = curr.value - prev.value;
      // 累计计数器跨周期重置时，新周期读数本身即为已产生用量；余量回补不算消耗。
      const consumed = prev.rising ? (delta >= 0 ? delta : curr.value) : (delta <= 0 ? -delta : 0);
      usage += Math.max(0, consumed);
    }
    bucket.usage = usage;
  }

  const unit = quantity(agent.primary)?.unit ?? '';
  const header = (
    <div className="usage-panel__header">
      <span className="usage-panel__title">
        <span className="usage-panel__title-zh">一周用量</span>
        <span className="usage-panel__title-en">Weekly Usage (7D)</span>
      </span>
      <span className="usage-panel__meta">
        {unit && `单位 ${unit} · `}{series.length} 条记录
      </span>
    </div>
  );

  if (series.length < 2) {
    return (
      <div className="usage-panel" aria-label="一周用量，历史记录积累中">
        {header}
        <div className="usage-panel__empty">
          {historyError ?? (series.length === 0
            ? '暂无历史记录，产生用量后自动积累'
            : '已记录 1 条真实读数，产生用量后自动更新')}
        </div>
      </div>
    );
  }

  const total = buckets.reduce((sum, bucket) => sum + bucket.usage, 0);
  if (total <= 0) {
    return (
      <div className="usage-panel" aria-label="一周用量">
        {header}
        <div className="usage-panel__empty">近 7 天读数无变化，产生用量后自动更新</div>
      </div>
    );
  }

  const max = Math.max(...buckets.map((bucket) => bucket.usage));
  const tone = usageTone(agent, now);
  const daysWithData = buckets.filter((bucket) => bucket.points > 0).length;

  return (
    <div
      className={`usage-panel usage-panel--${tone}`}
      aria-label="一周用量，按天汇总真实历史记录"
      title="按天汇总最近 7 天真实历史读数的用量；无数据的日期留空"
    >
      {header}
      {/* 与 TokenPanel 的「计量主体 + 已报告」两行等高，保证三张卡片的图区基线对齐 */}
      <div className="usage-panel__window" title="最近 7 个自然日的真实历史读数">
        <span>{buckets[0].key.slice(5).replace('-', '/')} – {buckets[WEEK_DAYS - 1].key.slice(5).replace('-', '/')}</span>
        <span>{unit ? `单位 ${unit}` : '真实读数'}</span>
      </div>
      <div className="token-panel__total" title={`最近 7 天按天汇总用量合计 ${formatUsage(total)}${unit}`}>
        <span>近 7 天合计</span><strong>{formatUsage(total)}</strong><span>{unit}</span>
      </div>
      <div className="usage-panel__plot">
        {buckets.map((bucket) => {
          const pct = (bucket.usage / max) * 100;
          const value = bucket.usage > 0 ? formatUsage(bucket.usage) : '';
          const tooltip = bucket.points === 0
            ? `${bucket.key}：暂无记录`
            : `${bucket.key}：用量 ${formatUsage(bucket.usage)}${unit} · ${bucket.points} 条读数`;
          return (
            <div
              key={bucket.key}
              className={`usage-panel__col ${bucket.today ? 'usage-panel__col--today' : ''}`}
              title={tooltip}
              aria-label={tooltip}
            >
              <span className="usage-panel__value">{value}</span>
              <div className="usage-panel__track">
                {pct > 0 && <div className="usage-panel__bar" style={{ height: `${pct}%` }} />}
              </div>
              <span className="usage-panel__day">{bucket.label}</span>
            </div>
          );
        })}
      </div>
      <div className="usage-panel__footnote">按天汇总真实读数 · {daysWithData} 天有记录 · 无数据日期留空</div>
    </div>
  );
}
