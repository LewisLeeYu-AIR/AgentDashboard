import { describe, expect, it } from 'vitest';
import {
  bucketTokens,
  clampRatio,
  dedupeTokenRecords,
  normalizeSnapshot,
  ratioFromRemaining,
  startOfDay,
  startOfWeek,
  type TokenRecord,
} from './normalize.js';
import type { AgentSnapshot } from './types.js';

const snap = (ratio: number): AgentSnapshot => ({
  id: 'x',
  name: 'X',
  health: 'ok',
  primary: {
    kind: 'ratio', ratio, remaining: null, limit: null, unit: 'pct', resetsAt: null,
    window: { kind: 'fiveHour', durationMs: null, startsAt: null },
  },
  secondary: null,
  burn: null,
  reset: null,
  fetchedAt: '2026-11-03T13:30:00+08:00',
  source: 'mock',
});

describe('clampRatio（S1/A2：比例是指针唯一驱动量）', () => {
  it('正常值原样返回', () => {
    expect(clampRatio(0.72)).toEqual({ ratio: 0.72, clamped: false });
  });
  it('越界钳制并报告，不静默修正', () => {
    expect(clampRatio(1.2)).toEqual({ ratio: 1, clamped: true });
    expect(clampRatio(-0.1)).toEqual({ ratio: 0, clamped: true });
  });
  it('非有限值不是读数：返回 null，不钳成 0', () => {
    expect(clampRatio(Number.NaN)).toEqual({ ratio: null, clamped: false });
    expect(clampRatio(Number.POSITIVE_INFINITY)).toEqual({ ratio: null, clamped: false });
  });
});

describe('ratioFromRemaining（缺分母不编造）', () => {
  it('remaining/limit 齐全时计算', () => {
    expect(ratioFromRemaining(41, 100)).toBe(0.41);
  });
  it('缺任一或分母非正 → null', () => {
    expect(ratioFromRemaining(null, 100)).toBeNull();
    expect(ratioFromRemaining(41, null)).toBeNull();
    expect(ratioFromRemaining(41, 0)).toBeNull();
  });
});

describe('normalizeSnapshot', () => {
  it('钳制越界比例并写入 errors', () => {
    const { snapshot, errors } = normalizeSnapshot(snap(1.5));
    expect(snapshot.primary.kind === 'ratio' && snapshot.primary.ratio).toBe(1);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.code).toBe('ratio-clamped');
  });
  it('不估算缺失的 resetsAt', () => {
    const { snapshot } = normalizeSnapshot(snap(0.5));
    expect(snapshot.primary.kind === 'ratio' && snapshot.primary.resetsAt).toBeNull();
  });
  it('主指标比例非有限 → no-data 且 hasReading=false，不把 0 当成「额度耗尽」', () => {
    const { snapshot, errors } = normalizeSnapshot(snap(Number.NaN));
    expect(snapshot.health).toBe('no-data');
    expect(snapshot.hasReading).toBe(false);
    expect(errors.map((error) => error.code)).toEqual(['ratio-invalid']);
  });
  it('副指标比例非有限 → 只丢弃副指标，主指标照常', () => {
    const invalid = { ...snap(0).primary, ratio: Number.NaN };
    const { snapshot, errors } = normalizeSnapshot({ ...snap(0.5), secondary: invalid });
    expect(snapshot.secondary).toBeNull();
    expect(snapshot.health).toBe('ok');
    expect(errors.map((error) => error.code)).toEqual(['ratio-invalid']);
  });
});

describe('token 三口径分桶', () => {
  const records: TokenRecord[] = [
    { id: 'm1', at: '2026-11-03T10:00:00+08:00', tokens: 100 },
    { id: 'm2', at: '2026-11-03T11:00:00+08:00', tokens: 50 },
    { id: 'm1', at: '2026-11-03T12:00:00+08:00', tokens: 999 }, // 重复消息：取末现（流式分段终值）
    { id: 'm3', at: '2026-11-01T09:00:00+08:00', tokens: 500 }, // 早于区间
  ];

  it('按消息 id 去重（同 id 取末现）', () => {
    const deduped = dedupeTokenRecords(records);
    expect(deduped.map((r) => r.id)).toEqual(['m1', 'm2', 'm3']);
    expect(deduped.find((r) => r.id === 'm1')?.tokens).toBe(999);
  });

  it('区间起点缺失 → null（显示「—」，不从日志首条倒推）', () => {
    expect(bucketTokens(records, null)).toBeNull();
  });

  it('只累计区间内记录（去重后按末值），并返回口径起点', () => {
    const out = bucketTokens(records, Date.parse('2026-11-03T00:00:00+08:00'));
    expect(out?.value).toBe(999 + 50); // m1 取末现 999 而非首现 100
    expect(out?.periodStart).toBe('2026-11-02T16:00:00.000Z');
  });
});

describe('口径起点', () => {
  it('startOfDay 返回本地当日 00:00', () => {
    const ms = new Date(2026, 10, 3, 15, 42).getTime();
    expect(new Date(startOfDay(ms)).getHours()).toBe(0);
    expect(new Date(startOfDay(ms)).getDate()).toBe(3);
  });
  it('startOfWeek 返回最近周一 00:00', () => {
    // 2026-11-03 是周二 → 周一应为 2026-11-02
    const tue = new Date(2026, 10, 3, 15, 42).getTime();
    const week = new Date(startOfWeek(tue));
    expect(week.getDay()).toBe(1);
    expect(`${week.getFullYear()}-${week.getMonth() + 1}-${week.getDate()}`).toBe('2026-11-2');
  });
});
