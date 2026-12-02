import { describe, expect, it } from 'vitest';
import {
  ARC_SEGMENTS,
  angleForRatio,
  DANGER_ZONE,
  describeArc,
  MAJOR_TICKS,
  MINOR_TICKS,
  polarPoint,
  RADIUS,
} from './gauge-math';

describe('gauge geometry', () => {
  it('maps 0%, 50% and 100% to the 270-degree sweep', () => {
    expect(angleForRatio(0)).toBe(135);
    expect(angleForRatio(0.5)).toBe(270);
    expect(angleForRatio(1)).toBe(405);
  });

  it('clamps out-of-range ratios', () => {
    expect(angleForRatio(-0.2)).toBe(135);
    expect(angleForRatio(1.2)).toBe(405);
  });

  it('draws arcs with exact start and end points', () => {
    const path = describeArc(RADIUS.quota, 0.2, 0.8);
    const numbers = path.match(/-?\d+\.\d+/g)?.map(Number);
    expect(numbers).toBeDefined();
    const start = polarPoint(RADIUS.quota, angleForRatio(0.2));
    const end = polarPoint(RADIUS.quota, angleForRatio(0.8));
    expect(numbers?.[0]).toBeCloseTo(start.x, 3);
    expect(numbers?.[1]).toBeCloseTo(start.y, 3);
    expect(numbers?.slice(-2)[0]).toBeCloseTo(end.x, 3);
    expect(numbers?.slice(-2)[1]).toBeCloseTo(end.y, 3);
  });

  it('contains 11 major and 40 minor ticks, including a major tick at zero', () => {
    expect(MAJOR_TICKS).toHaveLength(11);
    expect(MINOR_TICKS).toHaveLength(40);
    expect(MAJOR_TICKS[0]).toBe(0);
  });

  it('omits zero-length arcs instead of emitting a degenerate path', () => {
    expect(describeArc(RADIUS.quota, 0, 0)).toBe('');
    expect(describeArc(RADIUS.quota, 0.5, 0.5)).toBe('');
  });

  it('keeps the reference concentric order: band outside the tick ring', () => {
    expect(RADIUS.bezel).toBeGreaterThan(RADIUS.quota);
    expect(RADIUS.quota + RADIUS.quotaBand / 2).toBeLessThan(RADIUS.bezel);
    expect(RADIUS.quota - RADIUS.quotaBand / 2).toBeGreaterThan(RADIUS.tickOuter);
    expect(RADIUS.tickOuter).toBeGreaterThan(RADIUS.tickMajorInner);
    expect(RADIUS.tickMajorInner).toBeGreaterThan(RADIUS.numeral);
    expect(RADIUS.numeral).toBeLessThan(RADIUS.needle);
    expect(RADIUS.needle).toBeLessThan(RADIUS.tickMajorInner);
  });

  it('splits the progress band into 5% segments and marks a 20% danger zone', () => {
    expect(ARC_SEGMENTS).toHaveLength(19);
    expect(ARC_SEGMENTS[0]).toBeCloseTo(0.05);
    expect(ARC_SEGMENTS.at(-1)).toBeCloseTo(0.95);
    expect(DANGER_ZONE).toBe(0.2);
  });
});
