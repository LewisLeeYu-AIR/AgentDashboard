import { dateKey, shiftDate, TOKEN_HISTORY_DAYS } from '../../../core/token-meter/periods';
import { tokenGroups } from '../../../core/token-meter/presentation';
import type { TokenReport } from '../../../core/token-meter/types';
import { UsageHeatmap } from './UsageHeatmap';

interface Props {
  agentId: string;
  report?: TokenReport | null;
  scopeKey: string;
  now: number;
}

export function TokenHeatmap({ agentId, report, scopeKey, now }: Props) {
  const lastDay = dateKey(report ? Date.parse(report.range.to) - 1 : now, report?.range.timeZone ?? 'Asia/Shanghai');
  const groups = report ? tokenGroups(report, agentId) : [];
  // 仅在没有选定主体且账本内只有一个主体时使用该主体。
  const group = scopeKey ? groups.find(({ key }) => key === scopeKey) : groups.length === 1 ? groups[0] : undefined;
  const daily = new Map(group?.daily.map(({ date, tokens }) => [date, tokens]));
  const days = Array.from({ length: TOKEN_HISTORY_DAYS }, (_, index) => {
    const date = shiftDate(lastDay, index + 1 - TOKEN_HISTORY_DAYS);
    return { date, value: daily.get(date) ?? null };
  });
  return <UsageHeatmap unit="Token" days={days} />;
}
