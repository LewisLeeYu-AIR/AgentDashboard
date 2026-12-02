import { DailyBars } from './DailyBars';
import type { WorkbuddyCreditHistory } from '../../lib/workbuddy-credits';

export function WorkbuddyCreditChart({ history, note }: { history: WorkbuddyCreditHistory; note?: string | null }) {
  const days = history.days.slice(-7);
  const source = history.source === 'provider' ? '服务商已用积分记录'
    : history.source === 'local' ? '本机会话已用积分记录' : '暂无积分消耗记录';

  return (
    <section className="credit-usage-chart" aria-label="近 7 天 WorkBuddy 积分消耗">
      <div className="usage-panel__header">
        <span className="usage-panel__title-zh">近 7 天积分消耗</span>
        <span className="token-chart__subtitle" title={source}>精确用量 · 近 7 天</span>
      </div>
      <DailyBars days={days} unit="积分" format={value => value.toFixed(2)}
        describe={value => `已记录 ${value.toFixed(2)} 积分`} />
      {note && <div className="token-panel__notice" role="status">{note}</div>}
    </section>
  );
}
