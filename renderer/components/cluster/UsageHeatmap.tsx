import { useId } from 'react';

const LEVELS = ['无记录', '较低', '中等', '较高', '最高'];

export function UsageHeatmap({ unit, days }: { unit: 'Token' | '积分' | '用量'; days: readonly { date: string; value: number | null }[] }) {
  const titleId = useId();
  const max = Math.max(0, ...days.map(({ value }) => value ?? 0));
  return (
    <section className="token-heatmap" aria-labelledby={titleId}>
      <header className="token-heatmap__header">
        <h3 id={titleId}>近 {days.length} 天 {unit} 消耗点阵热力图</h3>
      </header>
      <ol className="token-heatmap__days" role="list">
        {days.map(({ date, value }) => {
          const level = value === null ? 0 : max > 0 ? 1 + Math.ceil(value / max * 3) : 1;
          const label = `${date} · ${LEVELS[level]}`;
          return <li key={date} data-level={level} title={label}><span className="sr-only">{label}</span></li>;
        })}
      </ol>
      <div className="token-heatmap__legend">
        {LEVELS.map((label, level) => <span key={label}><i data-level={level} aria-hidden="true" />{label}</span>)}
      </div>
    </section>
  );
}
