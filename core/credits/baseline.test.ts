import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { writeFileAtomic } from '../config.js';
import {
  BaselineStore, CYCLE_GRACE_MS, parseBaselines, rollBaseline, usedSinceBaseline,
} from './baseline.js';
import { periodWindow } from './period.js';

const dir = mkdtempSync(join(tmpdir(), 'agentdash-baseline-'));
const at = (iso: string) => Date.parse(iso);
// periodWindow 按本地日历取边界：用例用本地时间字段构造时刻，
// 不依赖运行机器的时区（CI 运行器为 UTC，写死 +08:00 时刻会落到上个月）。
const local = (year: number, month: number, day: number, hour = 0, minute = 0, second = 0) =>
  new Date(year, month, day, hour, minute, second).getTime();
const NOON_NOV_10 = local(2026, 10, 10, 12);

describe('周期窗口', () => {
  const now = NOON_NOV_10;

  it('日/周/月按本地日历边界，周从周一开始', () => {
    const day = periodWindow('day', now);
    const start = new Date(day.from);
    expect([start.getDate(), start.getHours(), Date.parse(day.to) - Date.parse(day.from)]).toEqual([10, 0, 86_400_000]);
    const week = periodWindow('week', now);
    expect(new Date(week.from).getDay()).toBe(1);
    const month = periodWindow('month', now);
    expect(new Date(month.from).getDate()).toBe(1);
    expect(new Date(month.to).getMonth()).toBe(new Date(month.from).getMonth() + 1);
  });

  it('跨月当天切到新窗口', () => {
    const next = periodWindow('month', at('2026-12-01T00:30:00'));
    expect(new Date(next.from).getDate()).toBe(1);
    expect(new Date(next.from).getMonth()).toBe(11);
  });

  it('自定义天数按固定长度分桶，与调用时刻无关', () => {
    const a = periodWindow('custom', now, 7);
    const b = periodWindow('custom', now + 3_600_000, 7);
    expect(a.from).toBe(b.from);
    expect(Date.parse(a.to) - Date.parse(a.from)).toBe(7 * 86_400_000);
    const clamp = periodWindow('custom', now, 0);
    expect(Date.parse(clamp.to) - Date.parse(clamp.from)).toBe(86_400_000);
  });
});

describe('基线滚动', () => {
  const window = periodWindow('month', NOON_NOV_10);
  const now = NOON_NOV_10;

  it('首次使用建立 install 基线', () => {
    const b = rollBaseline(null, 1242.88, window, now)!;
    expect(b).toMatchObject({ kind: 'install', value: 1242.88, windowFrom: window.from });
    expect(usedSinceBaseline(b, 1300)).toBeCloseTo(57.12);
  });

  it('同一周期内基线不动，本期已用随累计增长', () => {
    const first = rollBaseline(null, 1000, window, now)!;
    expect(rollBaseline(first, 1050, window, now)).toBe(first);
    expect(usedSinceBaseline(first, 1050)).toBe(50);
  });

  it('周期起点变化就重建基线；亚秒抖动不算换轮', () => {
    const first = rollBaseline(null, 1000, window, now)!;
    const nextAt = local(2026, 11, 1, 0, 0, 1);
    const nextWindow = periodWindow('month', nextAt);
    expect(rollBaseline(first, 1200, nextWindow, nextAt))
      .toMatchObject({ kind: 'cycle', value: 1200, windowFrom: nextWindow.from });

    // 同一窗口、起点只差 400ms（机器时钟抖动）：保持基线，不清零
    const jitter = {
      from: new Date(at(window.from) + 400).toISOString(),
      to: window.to,
    };
    expect(rollBaseline(first, 1200, jitter, now)).toBe(first);
  });

  it('从无周期切到有周期时建立 cycle 基线', () => {
    const install = rollBaseline(null, 800, null, now)!;
    expect(rollBaseline(install, 900, window, now)).toMatchObject({ kind: 'cycle', value: 900 });
  });

  it('累计值回落（日志被清空）时按当前值重建，本期已用归零', () => {
    const install = rollBaseline(null, 1242, window, now)!;
    const rebuilt = rollBaseline(install, 3, window, now)!;
    expect(rebuilt.value).toBe(3);
    expect(usedSinceBaseline(rebuilt, 3)).toBe(0);
    expect(usedSinceBaseline(rebuilt, 10)).toBe(7);
  });
});

describe('基线持久化', () => {
  it('写入后可恢复，坏文件回退为空', () => {
    const path = join(dir, 'credits.json');
    const store = new BaselineStore(path, writeFileAtomic, () => at('2026-11-10T12:00:00Z'));
    const window = periodWindow('month', at('2026-11-10T12:00:00Z'));
    store.set('workbuddy', rollBaseline(null, 100, window, at('2026-11-10T12:00:00Z'))!);
    const restored = new BaselineStore(path, writeFileAtomic);
    expect(restored.get('workbuddy')?.value).toBe(100);
    expect(JSON.parse(readFileSync(path, 'utf8')).workbuddy.kind).toBe('install');

    expect(parseBaselines({ qoder: { value: 'x' } })).toEqual({});
    expect(parseBaselines(null)).toEqual({});
  });
});
