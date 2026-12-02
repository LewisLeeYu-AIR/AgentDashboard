import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  isAgentSnapshot,
  isAppSettings,
  isManualEntry,
  isMetric,
  isSnapshotSet,
} from './guards.js';
import type { AgentSnapshot, SnapshotSet } from './types.js';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(
  readFileSync(join(here, 'fixtures', 'snapshot.json'), 'utf8'),
) as SnapshotSet;

const validSettings = {
  startupMode: 'tray',
  autostart: false,
  displayMode: 'window',
  alwaysOnTop: false,
  refreshIntervalSec: 60,
  balanceThresholds: { zcode: 5 },
  tokenCounterPeriod: 'auto',
};

describe('契约守卫：SnapshotSet / AgentSnapshot', () => {
  it('接受契约 fixture', () => {
    expect(isSnapshotSet(fixture)).toBe(true);
    for (const agent of fixture.agents) expect(isAgentSnapshot(agent)).toBe(true);
  });

  it('拒绝非对象与缺顶层字段', () => {
    expect(isSnapshotSet(null)).toBe(false);
    expect(isSnapshotSet({})).toBe(false);
    expect(isSnapshotSet({ agents: [], fetchedAt: 'not-a-date', errors: [] })).toBe(false);
    expect(isSnapshotSet({ agents: [], fetchedAt: '2026-11-03T13:30:00+08:00' })).toBe(false);
  });

  it('拒绝缺字段的 AgentSnapshot（铁律：缺失即拒，不修复）', () => {
    const base = fixture.agents[0] as AgentSnapshot;
    for (const key of Object.keys(base) as Array<keyof AgentSnapshot>) {
      const broken: Record<string, unknown> = { ...base };
      delete broken[key];
      expect(isAgentSnapshot(broken), `missing ${String(key)}`).toBe(false);
    }
  });

  it('Metric 三型判别互斥', () => {
    expect(isMetric({ kind: 'ratio' })).toBe(false);
    expect(isMetric({ kind: 'absolute', value: 1, unit: 'usd', threshold: null })).toBe(true);
    expect(isMetric({ kind: 'counter', value: 1, unit: 'token', period: 'day', periodStart: null })).toBe(true);
    // unit 只允许 token 的 counter 不接受 msg
    expect(
      isMetric({ kind: 'counter', value: 1, unit: 'msg', period: 'day', periodStart: null }),
    ).toBe(false);
  });

  it('ISO 8601 校验拒绝普通字符串', () => {
    const base = fixture.agents[0] as AgentSnapshot;
    const broken = { ...base, fetchedAt: 'yesterday' };
    expect(isAgentSnapshot(broken)).toBe(false);
  });
});

describe('契约守卫：AppSettings / ManualEntry', () => {
  it('接受合法设置', () => {
    expect(isAppSettings(validSettings)).toBe(true);
  });

  it('拒绝非法枚举与缺字段', () => {
    expect(isAppSettings({ ...validSettings, refreshIntervalSec: 45 })).toBe(false);
    expect(isAppSettings({ ...validSettings, tokenCounterPeriod: 'month' })).toBe(false);
    expect(isAppSettings({ ...validSettings, autostart: 'yes' })).toBe(false);
    const { startupMode, ...missing } = validSettings;
    expect(startupMode).toBeDefined();
    expect(isAppSettings(missing)).toBe(false);
  });

  it('ManualEntry：primary 必填，secondary/burn/reset 可选', () => {
    const entry = {
      primary: { kind: 'ratio', ratio: 0.5, remaining: null, limit: null, unit: 'pct',
        resetsAt: null, window: { kind: 'fiveHour', durationMs: null, startsAt: null } },
      updatedAt: '2026-11-03T09:00:00+08:00',
    };
    expect(isManualEntry(entry)).toBe(true);
    expect(isManualEntry({ ...entry, primary: null })).toBe(false);
    expect(isManualEntry({ updatedAt: '2026-11-03T09:00:00+08:00' })).toBe(false);
  });
});
