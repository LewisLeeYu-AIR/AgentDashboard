import { describe, expect, it } from 'vitest';
import { dialReadout, metricAria, metricReading } from './format';
import { creditAccountScale, metricRatio } from './state';

describe('metric accessible reading', () => {
  it('uses the configured full scale for account credits while displaying the actual balance', () => {
    const metric = { kind: 'ratio' as const, ratio: 0.73, remaining: 5132.91, limit: 7109, unit: 'point' as const,
      resetsAt: null, window: { kind: 'custom' as const, durationMs: null, startsAt: null } };
    const scaled = creditAccountScale(metric, 5000);
    expect(metricRatio(scaled)).toBe(1);
    expect(dialReadout(scaled)).toEqual({ value: '5132.91', unit: 'pt', label: '剩余积分' });
    expect(scaled.kind === 'ratio' && scaled.limit).toBe(7109);
    expect(metricRatio(creditAccountScale({ ...metric, remaining: 2500 }, 5000))).toBe(0.5);
    expect(creditAccountScale(metric, null)).toBe(metric);
  });
  it.each([[42, '42', 'tok'], [26_600_000, '26.6', 'm tok']])(
    'keeps the Token unit visible for a local counter of %i', (amount, value, unit) => {
      const metric = { kind: 'counter' as const, unit: 'token' as const, value: Number(amount),
        period: 'week' as const, periodStart: null };
      expect(dialReadout(metric)).toMatchObject({ value, unit });
    },
  );

  it('uses the currency symbol only once', () => {
    expect(metricAria({ kind: 'absolute', value: 42.6, unit: 'cny', threshold: 100 }))
      .toBe('相对阈值 ¥42.60');
  });

  it('falls back to percent when only the ratio is known', () => {
    const reading = metricReading({
      kind: 'ratio', ratio: 0.72, remaining: null, limit: null, unit: 'msg',
      resetsAt: null, window: { kind: 'fiveHour', durationMs: null, startsAt: null },
    });
    expect(reading).toEqual({ value: '72', unit: '%', label: '5H 剩余' });
    expect(metricAria({
      kind: 'ratio', ratio: 0.72, remaining: null, limit: null, unit: 'msg',
      resetsAt: null, window: { kind: 'fiveHour', durationMs: null, startsAt: null },
    })).toBe('5H 剩余 72%');
  });

  it('does not infer account balance from locally used credits', () => {
    const reading = metricReading({ kind: 'absolute', value: 88, unit: 'point', threshold: 100 });
    expect(reading).toEqual({ value: '88.0', unit: 'pt', label: '本机已用积分' });
    expect(metricReading({ kind: 'absolute', value: 88, unit: 'point', threshold: null }).label)
      .toBe('本机已用积分');
  });

  it('keeps the native unit when remaining is known', () => {
    const reading = metricReading({
      kind: 'ratio', ratio: 0.41, remaining: 41, limit: 100, unit: 'msg',
      resetsAt: null, window: { kind: 'fiveHour', durationMs: null, startsAt: null },
    });
    expect(reading.value).toBe('41');
    expect(reading.unit).toBe('条');
  });
});
