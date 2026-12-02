import { describe, expect, it } from 'vitest';
import { computeTickerLayout, TICKER_SPEED_PX_PER_SEC } from './ticker-layout';

describe('computeTickerLayout 横向滚动带布局', () => {
  it('三卡宽屏：unit=卡宽+gap，shift=一整组，duration=shift/40，copies 填满视口', () => {
    // 1440 客户区约 1376，卡 476，gap 24
    const layout = computeTickerLayout(1376, 476, 24, 3);
    expect(layout.unit).toBe(500);
    expect(layout.shift).toBe(1500);
    expect(layout.durationSeconds).toBe(1500 / TICKER_SPEED_PX_PER_SEC);
    expect(layout.durationSeconds).toBe(37.5);
    // ceil(1376/500)+1 = 3+1 = 4
    expect(layout.copies).toBe(4);
  });

  it('单卡：shift 为一张卡步进，副本仅填满视口即可', () => {
    const layout = computeTickerLayout(1376, 476, 24, 1);
    expect(layout.unit).toBe(500);
    expect(layout.shift).toBe(500);
    expect(layout.copies).toBe(4);
  });

  it('N 卡：shift 随卡数线性增长，速度恒定故 duration 同比例增长', () => {
    const two = computeTickerLayout(1000, 400, 20, 2);
    const four = computeTickerLayout(1000, 400, 20, 4);
    expect(two.shift).toBe(840); // 2 * (400+20)
    expect(four.shift).toBe(1680); // 4 * (400+20)
    expect(four.durationSeconds).toBe(two.durationSeconds * 2);
  });

  it('窄屏：视口小于一单元时仍需至少 1+1 张副本保证接缝', () => {
    const layout = computeTickerLayout(390, 358, 24, 3);
    expect(layout.unit).toBe(382);
    expect(layout.copies).toBe(Math.ceil(390 / 382) + 1); // = 3
  });

  it('gap=0 时 unit 退化为卡宽，不产生负偏移', () => {
    const layout = computeTickerLayout(1000, 500, 0, 2);
    expect(layout.unit).toBe(500);
    expect(layout.shift).toBe(1000);
  });

  it('非法/退化输入返回全零安全值，不产生 0 周期或 NaN', () => {
    for (const args of [
      [1000, 0, 24, 3],
      [1000, 476, 24, 0],
      [Number.NaN, 476, 24, 3],
      [1000, -10, 24, 3],
    ]) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const layout = computeTickerLayout(...(args as [number, number, number, number]));
      expect(layout).toEqual({ unit: 0, shift: 0, durationSeconds: 0, copies: 0 });
    }
  });
});
