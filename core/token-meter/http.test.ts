import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it, vi } from 'vitest';
import { startCore } from '../server.js';
import { makePaths } from '../config.js';
import { buildMockSnapshot } from '../providers/mock.js';
import { isTokenReport } from './presentation.js';
import { periodRange, rangeDays } from './periods.js';
import type { TokenMeter } from './types.js';

const root = mkdtempSync(join(tmpdir(), 'agentdash-token-http-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
it('近 90 天按本地日历跨越夏令时，并包含今天', () => {
  const range = periodRange('last-90-days', Date.parse('2026-11-06T05:00:00Z'), 'America/New_York');
  expect(range.from).toBe('2026-08-09T04:00:00.000Z');
  const days = rangeDays(range);
  expect(days).toHaveLength(90);
  expect(days.at(-1)).toBe('2026-11-06');
});

it('Token API 只查询，参数白名单与范围校验；失败不改变额度来源', async () => {
  const sync = vi.fn(async () => {});
  const meter: TokenMeter = { sync, query: vi.fn(async (_scope, range) => ({ summaries: [], range,
    coverage: 'unknown', coverageLabel: '本机', syncedAt: null, issues: [{ code: 'checkpoint-unreadable', count: 1 }] })) };
  const h = await startCore({ paths: makePaths(root), desiredPort: 0, staticDir: null, tokenMeter: meter,
    providers: [{ id: 'codex', label: 'Codex', probe: async () => ({ ok: true, credentialType: 'none' }),
      read: async () => ({ ...buildMockSnapshot('codex', 'normal'), source: 'api' }) }] });
  const url = `http://127.0.0.1:${h.port}`;
  try {
    const response = await fetch(`${url}/api/tokens?agent=codex&period=day`);
    expect(response.status).toBe(200);
    expect(isTokenReport(await response.json())).toBe(true);
    for (const days of [30, 90]) {
      const response = await fetch(`${url}/api/tokens?agent=codex&period=last-${days}-days`);
      expect(response.status).toBe(200);
      const history: unknown = await response.json();
      if (!isTokenReport(history)) throw new Error('invalid historical report');
      expect(rangeDays(history.range)).toHaveLength(days);
      expect(meter.query).toHaveBeenLastCalledWith({ agentId: 'codex' }, history.range);
    }
    expect(sync).not.toHaveBeenCalled();
    for (const query of ['path=C:/secrets', 'agent=other', 'agent=codex&agent=zcode', 'period=foo',
      'timezone=not-a-zone', 'from=2026-10-01T00:00:00Z',
      'from=2026-10-01T00:00:00Z&to=2026-11-02T00:00:00Z']) {
      expect((await fetch(`${url}/api/tokens?${query}`)).status).toBe(400);
    }
    const snapshot = await (await fetch(`${url}/api/snapshot`)).json();
    expect(snapshot.agents[0]).toMatchObject({ source: 'api', health: 'ok', burn: null });
    expect(snapshot.errors).toEqual([]);
    const count = sync.mock.calls.length;
    await fetch(`${url}/api/snapshot`);
    expect(sync.mock.calls.length).toBe(count); // 回填完成不会令每次 GET 都绕过 TTL。
  } finally { await h.close(); }
});
