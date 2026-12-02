interface Props {
  days: readonly { date: string; value: number | null }[];
  unit: string;
  format: (value: number) => string;
  describe?: (value: number) => string;
}

export function DailyBars({ days, unit, format, describe }: Props) {
  const maximum = Math.max(0, ...days.map(day => day.value ?? 0));
  return <div className="usage-panel__plot" aria-label={`每日用量 · ${unit}`}>
    {days.map(({ date, value }) => {
      const reading = value === null ? '暂无可定位的用量记录' : describe?.(value) ?? `${value.toLocaleString('zh-CN', { maximumSignificantDigits: 10 })} ${unit}`;
      const title = `${date}：${reading}`;
      return <div key={date} className="usage-panel__col" aria-label={title} title={title}>
        <span className="usage-panel__value">{value === null ? '—' : format(value)}</span>
        <div className="usage-panel__track">{value !== null && value > 0 &&
          <div className="usage-panel__bar" style={{ height: `${value / maximum * 100}%` }} />}</div>
        <span className="usage-panel__day">{date.slice(5).replace('-', '/')}</span>
      </div>;
    })}
  </div>;
}
