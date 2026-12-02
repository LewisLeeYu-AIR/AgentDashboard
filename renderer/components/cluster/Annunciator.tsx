import type { AgentSnapshot, Freshness } from '../../../core/types';
import { isSpentMetric, quotaTone, resetVisualState, timeRatio } from '../../lib/state';
import { detailNote } from '../../lib/agent-detail';
import { resetCounts } from './ResetPanel';

interface AnnunciatorProps {
  agent: AgentSnapshot;
  freshness: Freshness;
  now: number;
  selfTesting: boolean;
}

export function Annunciator({ agent, freshness, now, selfTesting }: AnnunciatorProps) {
  const reset = resetVisualState(agent.reset, now);
  const counts = resetCounts(agent, now);
  const hasCards = counts !== null && (counts.fiveHour.length > 0 || counts.weekly.length > 0);
  const spent = isSpentMetric(agent.primary);
  // 指示灯只显示项目自带的说明：provider 原文可能含账户或认证信息（与详情页 detailNote 同一规则）
  const creditNote = spent ? detailNote(agent.degraded) : null;
  const localRecord = /^本机(?:累计|记录|未找到)/.test(agent.degraded ?? '');
  const low = agent.health === 'ok' && freshness !== 'expired'
    && quotaTone(agent.primary, timeRatio(agent.primary, now)) === 'danger';
  const disconnected = agent.health === 'auth-required' || agent.health === 'unreachable';
  const resetTitle = agent.id === 'zcode' && agent.source !== 'mock'
    ? counts ? `5 小时重置 ${counts.fiveHour.length} 次，每周重置 ${counts.weekly.length} 次；使用条件以 Zcode 为准`
      : agent.resetStatus?.note ?? '重置次数待同步'
    : reset.state === 'none' ? '无此权益'
    : reset.state === 'empty' ? '重置次数已用完'
      : `${reset.state === 'available' ? '可主动重置' : '当前不可重置'}，剩余 ${agent.reset?.count ?? 0} 次${reset.expiring ? '，权益即将到期' : ''}`;

  const lamps = [
    spent
      ? {
        label: `积分来源：${creditNote ?? '未说明'}`,
        title: creditNote ?? '积分来源未说明',
        color: 'warn',
        on: agent.health === 'ok' && freshness === 'fresh',
        outline: localRecord,
        pulse: false,
      }
      : {
        label: `重置资格：${resetTitle}`,
        title: resetTitle,
        color: 'warn',
        on: agent.health !== 'no-data' && agent.health !== 'auth-required'
          && (hasCards || reset.state === 'available' || reset.state === 'unavailable'),
        outline: reset.state === 'unavailable',
        pulse: reset.expiring && agent.health === 'ok',
      },
    spent
      ? { label: low ? '积分：剩余不足 20%' : '积分灯：未触发', title: low ? '剩余积分不足总量的 20%' : '积分余额未进入危险区', color: 'danger', on: low, outline: false, pulse: false }
      : { label: low ? '低额度：剩余不足 20%' : '低额度灯：未触发', title: low ? '剩余不足 20%' : '额度未进入危险区', color: 'danger', on: low, outline: false, pulse: false },
    { label: `数据新鲜度：${freshness === 'fresh' ? '正常' : freshness === 'stale' ? '陈旧' : '过期'}`, title: freshness === 'fresh' ? '数据新鲜' : freshness === 'stale' ? '数据陈旧' : '数据已过期', color: 'warn', on: freshness !== 'fresh' && agent.health !== 'no-data', outline: false, pulse: false },
    { label: disconnected ? '连接异常' : '连接正常', title: disconnected ? (agent.health === 'auth-required' ? '需要重新登录' : '数据源不可达') : '连接正常', color: 'danger', on: disconnected, outline: false, pulse: false },
  ];

  return (
    <div className="annunciator" aria-label="状态指示灯">
      {lamps.map((lamp, index) => (
        <span
          key={lamp.label}
          className={`lamp lamp--${lamp.color} ${lamp.on ? 'is-on' : ''} ${lamp.outline ? 'is-outline' : ''} ${lamp.pulse ? 'is-expiring' : ''}`}
          role="img"
          aria-label={lamp.label}
          title={lamp.title}
          tabIndex={0}
        >
          <span className="lamp__tooltip" aria-hidden="true">{lamp.title}</span>
          {selfTesting && (
            <span className="lamp__self-test" style={{ animationDelay: `${1370 + (3 - index) * 60}ms` }} />
          )}
        </span>
      ))}
    </div>
  );
}
