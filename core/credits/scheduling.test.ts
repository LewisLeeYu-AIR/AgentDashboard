import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startCore, type CoreHandle } from '../server.js';
import { makePaths } from '../config.js';
import { buildMockSnapshot } from '../providers/mock.js';
import type { SnapshotSet, UsageProvider } from '../types.js';
import type { TokenMeter } from '../token-meter/types.js';

let handle: CoreHandle | undefined;
let directory: string;
afterEach(async () => {
  await handle?.close();
  handle = undefined;
  vi.useRealTimers();
  if (directory) rmSync(directory, { recursive: true, force: true });
});

describe('积分后台查询', () => {
  it('Token 回填完成和统计口径修改均不提前查询积分', async () => {
    directory = mkdtempSync(join(tmpdir(), 'credits-token-'));
    let finishSync!: () => void;
    const sync = vi.fn(() => new Promise<void>((resolve) => { finishSync = resolve; }));
    const meter: TokenMeter = { sync, query: async (_scope, range) => ({
      summaries: [], range, coverage: 'unknown', coverageLabel: '本机', syncedAt: null, issues: [],
    }) };
    let reads = 0;
    handle = await startCore({ paths: makePaths(directory), staticDir: null, desiredPort: 0, tokenMeter: meter,
      providers: [{ id: 'workbuddy', label: 'Qoder',
        async probe() { return { ok: true, credentialType: 'none' }; },
        async read() { reads += 1; return buildMockSnapshot('workbuddy', 'normal'); },
      }],
    });
    const base = `http://127.0.0.1:${handle.port}`;
    await fetch(`${base}/api/snapshot`);
    finishSync();
    await vi.waitFor(() => expect(sync).toHaveResolved());
    await fetch(`${base}/api/snapshot`);
    expect(reads).toBe(1);
    const settings = await (await fetch(`${base}/api/settings`)).json();
    await fetch(`${base}/api/settings`, { method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...settings, tokenCounterPeriod: 'day' }),
    });
    await fetch(`${base}/api/snapshot`);
    expect(reads).toBe(1);
    finishSync();
  });

  it('无页面请求也按各自频率查询，手动刷新可提前查询，设置及重启保留周期', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    directory = mkdtempSync(join(tmpdir(), 'credits-schedule-'));
    const paths = makePaths(directory);
    let reads = 0;
    const providers: UsageProvider[] = [{ id: 'workbuddy', label: 'WorkBuddy',
      async probe() { return { ok: true, credentialType: 'none' }; },
      async read() { reads++; return { ...buildMockSnapshot('workbuddy', 'normal'), source: 'api' }; },
    }];
    handle = await startCore({ paths, providers, staticDir: null, desiredPort: 0 });
    let base = `http://127.0.0.1:${handle.port}`;
    const settings = await (await fetch(`${base}/api/settings`)).json();
    await fetch(`${base}/api/settings`, { method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...settings, credits: { refreshIntervals: { workbuddy: 86400 } } }) });
    const first: SnapshotSet = await (await fetch(`${base}/api/snapshot`)).json();
    expect(first.agents[0].refreshIntervalSec).toBe(86400);
    vi.setSystemTime(Date.now() + 5 * 3600_000);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reads).toBe(1);
    await fetch(`${base}/api/refresh`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(reads).toBe(2);
    await handle.close();
    handle = await startCore({ paths, providers, staticDir: null, desiredPort: 0 });
    base = `http://127.0.0.1:${handle.port}`;
    await fetch(`${base}/api/snapshot`);
    expect(reads).toBe(2);
    vi.setSystemTime(Date.now() + 24 * 3600_000);
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => expect(reads).toBe(3));
    await handle.close();
    handle = undefined;
    vi.setSystemTime(Date.now() + 24 * 3600_000);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reads).toBe(3);
  });

  it('失败后保留错误与原始时间，普通轮询不会反复查询', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    directory = mkdtempSync(join(tmpdir(), 'credits-failure-'));
    let reads = 0;
    handle = await startCore({ paths: makePaths(directory), staticDir: null, desiredPort: 0,
      providers: [{ id: 'workbuddy', label: 'Qoder',
        async probe() { return { ok: true, credentialType: 'none' }; },
        async read() { reads += 1; throw new Error('offline'); },
      }],
    });
    const base = `http://127.0.0.1:${handle.port}`;
    const first = await (await fetch(`${base}/api/snapshot`)).json();
    await vi.advanceTimersByTimeAsync(120_000);
    await fetch(`${base}/api/snapshot`);
    const cached = await (await fetch(`${base}/api/snapshot`)).json();
    expect(reads).toBe(1);
    expect(cached.agents[0].fetchedAt).toBe(first.agents[0].fetchedAt);
    expect(cached.errors).toEqual(first.errors);
    await fetch(`${base}/api/refresh`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(reads).toBe(2);
  });
});
