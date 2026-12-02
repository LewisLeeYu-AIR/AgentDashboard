import type { AgentSnapshot } from '../../../core/types';
import { fullDateTime } from '../../lib/status';

export function resetCounts(agent: AgentSnapshot, now: number) {
  const status = agent.resetStatus;
  if (status?.health !== 'ok' || now - Date.parse(status.fetchedAt) > 5 * 60_000) return null;
  const valid = (dates: string[] | null) => (dates ?? []).filter((at) => Date.parse(at) > now).sort();
  return { fiveHour: valid(status.fiveHourExpiresAt), weekly: valid(status.weeklyExpiresAt) };
}

export function ResetPanel({ agent, now }: { agent: AgentSnapshot; now: number }) {
  if (agent.id !== 'zcode' || agent.source === 'mock') return null;
  const counts = resetCounts(agent, now);
  const note = counts ? '已查询重置卡；具体使用条件以 Zcode 为准'
    : agent.resetStatus?.health === 'ok' ? '重置次数数据陈旧，等待同步'
      : agent.resetStatus?.note ?? '重置次数尚未同步';
  return (
    <div className="reset-panel" aria-label="Zcode 重置次数" title={note}>
      <span>重置次数</span>
      {([['5 小时', counts?.fiveHour], ['每周', counts?.weekly]] as const).map(([label, dates]) => (
        <span key={label} title={dates?.[0] ? `最早到期 ${fullDateTime(dates[0])}` : note}>
          {label} <strong>{dates ? dates.length : '—'}</strong> 次
          {dates?.[0] && <small>到期 {fullDateTime(dates[0]).slice(0, 10)}</small>}
        </span>
      ))}
      {!counts && <small>{note}</small>}
    </div>
  );
}
