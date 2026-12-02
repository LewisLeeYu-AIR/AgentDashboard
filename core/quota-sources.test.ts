import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makePaths } from './config.js';
import { isQuotaSources, type QuotaSource } from './quota-sources.js';
import { startCore } from './server.js';
import type { AgentSnapshot, AppSettings, SnapshotSet } from './types.js';

const envName = 'AGENTDASH_QUOTA_TEST_FIXTURE';
const fixtureKey = 'example-test-key';
let base: string;
let upstream: string;
let jsonStatus = 200;
let jsonHits = 0;
let redirectHits = 0;
const origin = createServer((req, res) => {
  const reply = (body: unknown, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  if (req.url === '/api/user/self' && req.headers['new-api-user'] === '42' && req.headers.authorization === `Bearer ${fixtureKey}`) {
    return reply({ success: true, data: { quota: 2_000_000, used_quota: 500_000, access_token: fixtureKey } });
  }
  if (req.url === '/v1/usage' && req.headers.authorization === `Bearer ${fixtureKey}`) {
    return reply({ mode: 'quota_limited', isValid: true, rate_limits: [
      { window: '5h', remaining: 0, limit: 20, reset_at: '2030-01-01T05:00:00Z' },
      { window: '7d', remaining: 50, limit: 100 },
    ] });
  }
  if (req.url === '/unlimited/v1/usage') return reply({ isValid: true, remaining: -1 });
  if (req.url === '/percent') return reply({ data: { usedPercent: '65' } });
  if (req.url === '/header') return req.headers['x-api-key'] === fixtureKey ? reply({ data: { remaining: 12 } }) : reply({}, 401);
  if (req.url === '/large') return reply({ data: { remaining: 12 }, ignored: 'x'.repeat(520 * 1024) });
  if (req.url === '/mapped') {
    jsonHits++;
    return reply({ data: { remaining: 0, limit: 100 }, secret: fixtureKey }, jsonStatus);
  }
  if (req.url === '/malformed') return reply({ data: { limit: 100 }, secret: fixtureKey });
  if (req.url === '/redirect') return res.writeHead(302, { location: '/redirect-target' }).end();
  if (req.url === '/redirect-target') redirectHits++;
  return reply({ secret: fixtureKey }, 401);
});

let core: Awaited<ReturnType<typeof startCore>>;
let paths: ReturnType<typeof makePaths>;
let root: string;
let previousValue: string | undefined;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'agentdash-quota-'));
  paths = makePaths(root);
  previousValue = process.env[envName];
  process.env[envName] = fixtureKey;
  await new Promise<void>((resolve) => origin.listen(0, '127.0.0.1', resolve));
  const address = origin.address();
  if (!address || typeof address === 'string') throw new Error('missing fixture port');
  upstream = `http://127.0.0.1:${address.port}`;
  core = await startCore({ paths, providers: [], desiredPort: 0, staticDir: null });
  base = `http://127.0.0.1:${core.port}`;
});

afterAll(async () => {
  await core?.close();
  await new Promise<void>((resolve) => origin.close(() => resolve()));
  if (previousValue === undefined) delete process.env[envName]; else process.env[envName] = previousValue;
  if (root) await rm(root, { recursive: true, force: true });
});

function mapped(patch: Partial<QuotaSource> = {}): QuotaSource {
  return { id: 'fixture', name: '测试服务', template: 'json', enabled: false, url: `${upstream}/mapped`,
    unit: 'point', valuePath: 'data.remaining', limitPath: 'data.limit', ...patch };
}

function send(path: string, method: 'POST' | 'PUT', body: unknown, originHeader?: string) {
  return fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json',
    ...(originHeader ? { origin: originHeader } : {}) }, body: JSON.stringify(body) });
}

async function probe(source: QuotaSource): Promise<AgentSnapshot> {
  const response = await send('/api/quota-sources/test', 'POST', source);
  expect(response.status).toBe(200);
  const result = await response.text();
  expect(result).not.toContain(fixtureKey);
  return JSON.parse(result) as AgentSnapshot;
}

async function configure(sources: QuotaSource[]) {
  const settings = await (await fetch(`${base}/api/settings`)).json() as AppSettings;
  expect((await send('/api/settings', 'PUT', { ...settings, quotaSources: sources })).status).toBe(200);
}

async function snapshot(refresh = false): Promise<SnapshotSet> {
  return (await fetch(`${base}/api/${refresh ? 'refresh' : 'snapshot'}`,
    refresh ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' } : { method: 'GET' })).json() as Promise<SnapshotSet>;
}

describe('自定义额度来源', () => {
  it('通过 New API 用户身份和 Sub2API 的 /v1/usage 读取，并保留真实零额度与重置时间', async () => {
    const common = { id: 'relay', name: '转发服务', enabled: false, credentialEnv: envName };
    expect((await probe({ ...common, template: 'new-api', url: upstream, userId: '42', quotaPerUnit: 1_000_000 })).primary)
      .toMatchObject({ kind: 'absolute', unit: 'usd', value: 2 });
    const sub = await probe({ ...common, template: 'sub2api', url: `${upstream}/v1/` });
    expect(sub).toMatchObject({ health: 'ok', primary: { ratio: 0, remaining: 0, resetsAt: '2030-01-01T05:00:00.000Z' },
      secondary: { ratio: 0.5, window: { kind: 'weekly' } } });
    expect((await probe({ ...common, template: 'sub2api', url: `${upstream}/unlimited` })).health).toBe('no-data');
    expect((await probe({ ...common, template: 'sub2api', url: `${upstream}/v1`, credentialEnv: 'AGENTDASH_QUOTA_UNSET_FIXTURE' })).health)
      .toBe('auth-required');
  });

  it('把已用百分比转换为剩余比例', async () => {
    const source = mapped({ url: `${upstream}/percent`, unit: 'pct', valueMode: 'used', valuePath: 'data.usedPercent', limitPath: undefined });
    expect(await probe(source)).toMatchObject({ health: 'ok', primary: { ratio: 0.35, remaining: null, unit: 'pct' } });
  });

  it('使用配置的 X-API-Key，请求失败和过大响应都不算作有效读数', async () => {
    const source = mapped({ url: `${upstream}/header`, unit: 'usd', limitPath: undefined, credentialEnv: envName, authHeader: 'x-api-key' });
    expect(await probe(source)).toMatchObject({ health: 'ok', primary: { kind: 'absolute', value: 12 } });
    expect(await probe({ ...source, authHeader: 'bearer' })).toMatchObject({ health: 'auth-required', hasReading: false });
    expect(await probe({ ...source, url: `${upstream}/large` })).toMatchObject({ health: 'unreachable', hasReading: false });
  });

  it('拒绝非法地址、重复来源、跨源提交及凭据重定向', async () => {
    expect(isQuotaSources([mapped(), mapped()])).toBe(false);
    expect(isQuotaSources([mapped({ url: 'http://example.com/quota' })])).toBe(false);
    expect(isQuotaSources([mapped({ url: 'https://169.254.169.254/latest/meta-data' })])).toBe(false);
    expect(isQuotaSources([mapped({ url: 'https://0.0.0.0/quota' })])).toBe(false);
    expect(isQuotaSources([mapped({ url: 'https://[fe80::1]/quota' })])).toBe(false);
    expect(isQuotaSources([mapped({ url: 'https://example.com/quota?token=example' })])).toBe(false);
    expect(isQuotaSources([mapped({ credentialEnv: 'WORKBUDDY_TOKEN' })])).toBe(false);
    expect((await send('/api/quota-sources/test', 'POST', mapped(), 'https://external.example')).status).toBe(403);
    const settings = await (await fetch(`${base}/api/settings`)).json() as AppSettings;
    expect((await send('/api/settings', 'PUT', { ...settings, quotaSources: [mapped()] }, 'https://external.example')).status).toBe(403);
    expect((await probe(mapped({ url: `${upstream}/redirect`, credentialEnv: envName }))).health).toBe('unreachable');
    expect(redirectHits).toBe(0);
  });

  it('测试不保存，停用不轮询；查询失败保留原时间，改地址后清除旧读数', async () => {
    const disabled = mapped({ credentialEnv: envName });
    const trial = await probe(disabled);
    expect(trial).toMatchObject({ health: 'ok', primary: { ratio: 0, remaining: 0, limit: 100 } });
    const settings = await (await fetch(`${base}/api/settings`)).json() as AppSettings;
    expect(settings.quotaSources).toBeUndefined();
    const hits = jsonHits;
    await configure([disabled]);
    expect((await snapshot(true)).agents).toEqual([]);
    expect(jsonHits).toBe(hits);

    const enabled = { ...disabled, enabled: true };
    await configure([enabled]);
    const first = (await snapshot()).agents[0]!;
    expect(first).toMatchObject({ id: 'quota:fixture', health: 'ok', primary: { remaining: 0 } });
    const getHistory = async () => (await (await fetch(`${base}/api/history`)).json()).agents;
    expect(await getHistory()).toMatchObject([{ agentId: first.id, points: [{ fetchedAt: first.fetchedAt }] }]);
    jsonStatus = 401;
    try {
      expect((await snapshot(true)).agents[0]).toMatchObject({ health: 'auth-required', fetchedAt: first.fetchedAt, primary: { remaining: 0 } });
      await configure([{ ...enabled, url: `${upstream}/malformed` }]);
      expect(await getHistory()).toEqual([]);
      expect((await snapshot()).agents[0]).toMatchObject({ health: 'no-data', hasReading: false, primary: { remaining: null } });
      expect(readFileSync(paths.config, 'utf8')).not.toContain(fixtureKey);
      expect(readFileSync(paths.lastKnown, 'utf8')).not.toContain('quota:fixture');
      await configure([]);
      expect((await snapshot()).agents).toEqual([]);
    } finally { jsonStatus = 200; }
  });
});
