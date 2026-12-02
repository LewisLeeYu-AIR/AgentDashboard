import type { Metric, Unit, WindowKind } from '../../core/types';
import { metricDisplayLabel } from './agent-presentation';

export function compactNumber(value: number): { value: string; unit: string } {
  if (Math.abs(value) >= 1_000_000) return { value: (value / 1_000_000).toFixed(1), unit: 'm' };
  if (Math.abs(value) >= 1_000) return { value: (value / 1_000).toFixed(1), unit: 'k' };
  return { value: String(Math.round(value)), unit: '' };
}

export function unitLabel(unit: Unit): string {
  return { pct: '%', msg: '条', usd: '$', cny: '¥', token: 'tok', point: 'pt' }[unit];
}

export function windowLabel(kind: WindowKind): string {
  return { fiveHour: '5H 剩余', weekly: '每周剩余', monthly: '每月剩余', custom: '窗口剩余' }[kind];
}

/** 副表用的短窗口标签，避免 64px 宽度内放不下「每周剩余」 */
export function shortWindowLabel(kind: WindowKind): string {
  return { fiveHour: '5H', weekly: '每周', monthly: '每月', custom: '窗口' }[kind];
}

function nativeMetricReading(metric: Metric): { value: string; unit: string; label: string } {
  if (metric.kind === 'ratio') {
    // 只有比例可信时，中心读数必须改为百分比（docs/01 §5），不得沿用原生单位
    if (metric.remaining === null) {
      return {
        value: String(Math.round(metric.ratio * 100)),
        unit: '%',
        label: windowLabel(metric.window.kind),
      };
    }
    const compact = metric.unit === 'token' ? compactNumber(metric.remaining) : null;
    return {
      value: compact?.value
        ?? ((metric.unit === 'usd' || metric.unit === 'cny' || metric.unit === 'point') ? metric.remaining.toFixed(2) : String(Math.round(metric.remaining))),
      unit: compact?.unit || unitLabel(metric.unit),
      label: metric.unit === 'point' ? '剩余积分' : windowLabel(metric.window.kind),
    };
  }
  if (metric.kind === 'absolute' && metric.unit === 'point') {
    return {
      value: metric.value.toFixed(1),
      unit: unitLabel(metric.unit),
      label: '本机已用积分',
    };
  }
  if (metric.kind === 'absolute') {
    return {
      value: (metric.unit === 'usd' || metric.unit === 'cny') ? metric.value.toFixed(2) : String(metric.value),
      unit: unitLabel(metric.unit),
      label: metric.threshold === null ? '未设阈值' : '相对阈值',
    };
  }
  const compact = compactNumber(metric.value);
  return { value: compact.value, unit: compact.unit ? compact.unit + ' tok' : 'tok', label: '窗口消耗' };
}

export function metricReading(metric: Metric): { value: string; unit: string; label: string } {
  const reading = nativeMetricReading(metric);
  return { ...reading, label: metricDisplayLabel(metric, reading.label) };
}

/**
 * 表盘中心大读数：账户积分显示真实剩余值，其他比例型指标显示百分比。
 * 绝对值型指标保持原生单位。
 */
export function dialReadout(metric: Metric): { value: string; unit: string; label: string } {
  if (metric.kind === 'ratio' && metric.unit === 'point' && metric.remaining !== null) return metricReading(metric);
  if (metric.kind === 'ratio') {
    return {
      value: String(Math.round(metric.ratio * 100)),
      unit: '%',
      label: metricDisplayLabel(metric, metric.unit === 'point' ? '剩余积分' : windowLabel(metric.window.kind)),
    };
  }
  return metricReading(metric);
}

export function metricAria(metric: Metric): string {
  const reading = metricReading(metric);
  const currency = reading.unit === '¥' || reading.unit === '$';
  const prefix = currency ? reading.unit : '';
  const suffix = currency ? '' : reading.unit;
  return `${reading.label} ${prefix}${reading.value}${suffix}`;
}

export function durationParts(milliseconds: number): Array<{ value: string; unit: string }> {
  const totalMinutes = Math.max(0, Math.floor(milliseconds / 60_000));
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return [
    { value: String(days), unit: 'd' },
    { value: String(hours).padStart(2, '0'), unit: 'h' },
  ];
  return [
    { value: String(hours).padStart(2, '0'), unit: 'h' },
    { value: String(minutes).padStart(2, '0'), unit: 'm' },
  ];
}

export function clockTime(iso: string): string {
  const date = new Date(iso);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}
