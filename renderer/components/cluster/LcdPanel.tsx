import type { AgentSnapshot, Freshness, TokenCounterPeriod } from '../../../core/types';
import { QUOTA_TOOL_ID } from '../../../core/quota-sources';
import { clockTime, compactNumber, metricReading } from '../../lib/format';

interface LcdPanelProps {
  agent: AgentSnapshot;
  freshness: Freshness;
  now: number;
  tokenCounterPeriod?: TokenCounterPeriod;
}

function Digits({ value }: { value: string }) {
  return <span key={value} className="lcd__digits">{value}</span>;
}

/** 七段屏左段：距窗口重置的剩余时间，形如 00:49 m */
function Countdown({ metric, now }: { metric: AgentSnapshot['primary']; now: number }) {
  if (metric.kind !== 'ratio' || metric.resetsAt === null) return null;
  const remaining = Math.max(0, new Date(metric.resetsAt).getTime() - now);
  const totalMinutes = Math.floor(remaining / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return (
    <>
      <Digits value={`${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`} />
      <span className="lcd__unit">m</span>
    </>
  );
}

export function LcdPanel({ agent, freshness, now, tokenCounterPeriod = 'auto' }: LcdPanelProps) {
  const metric = agent.primary;
  const customQuota = agent.toolId === QUOTA_TOOL_ID;
  const statusText = agent.health === 'auth-required' ? customQuota ? '请检查查询凭据' : '需重新登录'
    : agent.health === 'no-data' ? '无数据'
      : agent.health === 'unreachable' ? agent.hasReading === false ? '额度接口离线' : `离线 · 最后 ${clockTime(agent.fetchedAt)}`
        : freshness === 'expired' ? `最后更新 ${clockTime(agent.fetchedAt)}`
          : null;

  if (statusText) {
    return (
      <div className={`lcd lcd--status lcd--${freshness}`} aria-live="off">
        <span>{statusText}</span>
      </div>
    );
  }

  let left: React.ReactNode = <Digits value="—" />;
  if (metric.kind === 'ratio' && metric.resetsAt !== null) {
    left = <Countdown metric={metric} now={now} />;
  } else if (metric.kind === 'absolute' || metric.kind === 'ratio' && (customQuota || metric.unit === 'point') && metric.remaining !== null) {
    const reading = metricReading(metric);
    left = (
      <>
        {(reading.unit === '¥' || reading.unit === '$') && <span className="lcd__unit">{reading.unit}</span>}
        <Digits value={reading.value} />
        {reading.unit !== '¥' && reading.unit !== '$' && <span className="lcd__unit">{reading.unit}</span>}
      </>
    );
  } else if (metric.kind === 'counter') {
    const reading = metricReading(metric);
    left = <><Digits value={reading.value} /><span className="lcd__unit">{reading.unit}</span></>;
  }

  // 消耗栏统一显示 token 量：三个仪表一律「消耗 + token 数值 + tok」，不混入阈值或分钟数。
  const burn = agent.burn?.periodStart
    && (tokenCounterPeriod === 'auto' || agent.burn.period === tokenCounterPeriod)
    ? agent.burn : null;
  // 积分型读数沿用 burnNote 说明来源；单位是 pt 而不是 tok，小数不可舍入掉
  const spent = metric.kind === 'absolute' && metric.unit === 'point';
  const compact = !burn ? null : spent && burn.value < 10_000
    ? { value: burn.value.toFixed(1), unit: '' } : compactNumber(burn.value);
  const creditAccount = metric.kind === 'ratio' && metric.unit === 'point';
  const quotaTotal = customQuota && metric.kind === 'ratio' && metric.limit !== null
    ? metricReading({ ...metric, remaining: metric.limit }) : null;
  const right = quotaTotal ? <>
    <span className="lcd__label">上限</span>
    <Digits value={quotaTotal.value} />
    <span className="lcd__unit">{quotaTotal.unit}</span>
  </> : customQuota ? null : creditAccount ? <>
    <span className="lcd__label">总量</span>
    <Digits value={metric.limit?.toFixed(1) ?? '—'} />
    <span className="lcd__unit">pt</span>
  </> : (
    <>
      <span className="lcd__label">{spent ? '已用' : agent.burnNote ? '已报' : '消耗'}</span>
      <Digits value={compact?.value ?? '—'} />
      {compact?.unit && <span className="lcd__unit">{compact.unit}</span>}
      <span className="lcd__unit">{spent ? 'pt' : 'tok'}</span>
    </>
  );

  return (
    <div className={`lcd lcd--${freshness}`} aria-live="off">
      <span className="lcd__marker" aria-hidden="true"><i /><i /><i /></span>
      <div className="lcd__segment lcd__segment--left">{left}</div>
      {right && <><span className="lcd__divider" />
      <div className="lcd__segment lcd__segment--right" title={[
        burn?.period === 'day' ? '今日' : burn?.period === 'week' ? '本周' : burn?.period === 'window' ? '滚动五小时' : '',
        agent.burnNote,
      ].filter(Boolean).join(' · ')}>{right}</div></>}
    </div>
  );
}
