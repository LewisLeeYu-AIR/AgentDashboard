import { createReadStream, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startCore, type CoreHandle } from './server.js';
import { makePaths, loadSettings, defaultSettings } from './config.js';
import { isHistorySet, isSnapshotSet } from './guards.js';
import { buildMockSnapshot } from './providers/mock.js';
import type { UsageProvider } from './types.js';
import type { TokenMeter } from './token-meter/index.js';

// 默认透传真实 fs；单个用例再让 createReadStream 返回会出错的流。
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, createReadStream: vi.fn(actual.createReadStream) };
});

const tmp = mkdtempSync(join(tmpdir(), 'agentdash-srv-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

let handle: CoreHandle;
let base: string;
let reads: number;

beforeAll(async () => {
  reads = 0;
  const providers: UsageProvider[] = ['claude-code', 'codex', 'zcode'].map((id) => ({
    id,
    label: id,
    async probe() {
      return { ok: true, credentialType: 'none' };
    },
    async read() {
      reads += 1;
      return buildMockSnapshot(id, 'normal');
    },
  }));
  handle = await startCore({ paths: makePaths(tmp), providers, staticDir: null, desiredPort: 0 });
  base = `http://127.0.0.1:${handle.port}`;
});

afterAll(async () => {
  await handle.close();
});

describe('HTTP 契约（M1-6/M1-7）', () => {
  it('历史接口只读、不触发采集，真实刷新入历史并在重启后保留', async () => {
    const paths = makePaths(join(tmp, 'history-http'));
    let reads = 0;
    const at = Date.now();
    const provider: UsageProvider = {
      id: 'codex', label: 'Codex',
      async probe() { return { ok: true, credentialType: 'none' }; },
      async read() {
        reads += 1;
        return { ...buildMockSnapshot('codex', 'normal'), source: 'api',
          fetchedAt: new Date(at - (3 - reads) * 60_000).toISOString() };
      },
    };
    const h = await startCore({ paths, providers: [provider], staticDir: null, desiredPort: 0 });
    const url = `http://127.0.0.1:${h.port}`;
    try {
      expect((await (await fetch(`${url}/api/history`)).json()).agents).toEqual([]);
      expect(reads).toBe(0);
      await fetch(`${url}/api/snapshot`);
      await fetch(`${url}/api/refresh`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      const history = await (await fetch(`${url}/api/history`)).json();
      expect(isHistorySet(history)).toBe(true);
      expect(history.agents[0].points).toHaveLength(2);
      expect(reads).toBe(2);
    } finally {
      await h.close();
    }
    const restarted = await startCore({ paths, providers: [provider], staticDir: null, desiredPort: 0 });
    try {
      const history = await (await fetch(`http://127.0.0.1:${restarted.port}/api/history`)).json();
      expect(history.agents[0].points).toHaveLength(2);
      expect(reads).toBe(2);
    } finally {
      await restarted.close();
    }
  });

  it('旧口径请求迟到的失败不能让新口径的健康 provider 进入退避', async () => {
    let rejectOld!: (error: Error) => void;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    let count = 0;
    const h = await startCore({
      paths: makePaths(join(tmp, 'token-period-race')), staticDir: null, desiredPort: 0,
      providers: [{
        id: 'codex', label: 'Codex',
        async probe() { return { ok: true, credentialType: 'none' }; },
        async read() {
          count += 1;
          if (count === 1) {
            markStarted();
            return new Promise((_resolve, reject) => { rejectOld = reject; });
          }
          return buildMockSnapshot('codex', 'normal');
        },
      }],
    });
    const url = `http://127.0.0.1:${h.port}`;
    let clock: ReturnType<typeof vi.spyOn> | undefined;
    try {
      const oldRequest = fetch(`${url}/api/snapshot`);
      await started;
      await fetch(`${url}/api/settings`, {
        method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...defaultSettings(), refreshIntervalSec: 30, tokenCounterPeriod: 'day' }),
      });
      expect((await (await fetch(`${url}/api/snapshot`)).json()).agents[0].health).toBe('ok');
      rejectOld(new Error('old period failed'));
      await oldRequest;
      // 缓存 30s 已过期，但错误退避的第一档 60s 尚未结束。
      const later = Date.now() + 31_000;
      clock = vi.spyOn(Date, 'now').mockReturnValue(later);
      await fetch(`${url}/api/snapshot`);
      await vi.waitFor(() => expect(count).toBe(3));
    } finally {
      clock?.mockRestore();
      await h.close();
    }
  });

  it('PUT Token 口径后 GET 快照立即使用新设置，不复用 TTL 内旧读数', async () => {
    const periods: string[] = [];
    const h = await startCore({
      paths: makePaths(join(tmp, 'token-period')), staticDir: null, desiredPort: 0,
      providers: [{
        id: 'claude-code', label: 'Claude Code',
        async probe() { return { ok: true, credentialType: 'none' }; },
        async read(_signal, options) {
          const period = options?.tokenCounterPeriod === 'day' ? 'day' : 'week';
          periods.push(period);
          return { ...buildMockSnapshot('claude-code', 'normal'), burn: {
            kind: 'counter', value: period === 'day' ? 12 : 42, unit: 'token', period,
            periodStart: new Date().toISOString(),
          } };
        },
      }],
    });
    const url = `http://127.0.0.1:${h.port}`;
    try {
      expect((await (await fetch(`${url}/api/snapshot`)).json()).agents[0].burn.value).toBe(42);
      const saved = await fetch(`${url}/api/settings`, {
        method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...defaultSettings(), tokenCounterPeriod: 'day' }),
      });
      expect(saved.status).toBe(200);
      expect((await (await fetch(`${url}/api/snapshot`)).json()).agents[0].burn)
        .toMatchObject({ period: 'day', value: 12 });
      expect(periods).toEqual(['week', 'day']);
    } finally {
      await h.close();
    }
  });

  it('GET /api/snapshot 返回结构正确的 SnapshotSet', async () => {
    const res = await fetch(`${base}/api/snapshot`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(isSnapshotSet(body)).toBe(true);
    expect(body.agents.map((a: { id: string }) => a.id)).toEqual(['claude-code', 'codex', 'zcode']);
    for (const agent of body.agents) {
      expect(agent.health).toBe('ok');
      expect(agent.primary).toBeDefined();
      expect(typeof agent.fetchedAt).toBe('string');
      expect(['api', 'manual', 'mock']).toContain(agent.source);
    }
    expect(Array.isArray(body.errors)).toBe(true);
  });

  it('并发请求只触发一次取数（单飞），TTL 内不重复取数', async () => {
    const before = reads;
    await Promise.all([fetch(`${base}/api/snapshot`), fetch(`${base}/api/snapshot`), fetch(`${base}/api/snapshot`)]);
    expect(reads - before).toBeLessThanOrEqual(3); // 第一次冷启动可能各 provider 各读一次
    const afterCold = reads;
    await fetch(`${base}/api/snapshot`);
    expect(reads).toBe(afterCold); // TTL 缓存命中
  });

  it('POST /api/refresh 绕过 TTL', async () => {
    const before = reads;
    const res = await fetch(`${base}/api/refresh`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(res.status).toBe(200);
    expect(isSnapshotSet(await res.json())).toBe(true);
    expect(reads).toBeGreaterThan(before);
  });

  it('POST /api/refresh 绕过 provider 退避', async () => {
    const dataDir = join(tmp, `backoff-${Date.now()}`);
    let flakyReads = 0;
    const flaky: UsageProvider = {
      id: 'claude-code',
      label: 'Claude Code',
      async probe() {
        return { ok: true, credentialType: 'none' };
      },
      async read() {
        flakyReads += 1;
        if (flakyReads === 1) throw new Error('down');
        return buildMockSnapshot('claude-code', 'normal');
      },
    };
    const h = await startCore({ paths: makePaths(dataDir), providers: [flaky], staticDir: null, desiredPort: 0 });
    try {
      const first = await fetch(`http://127.0.0.1:${h.port}/api/snapshot`);
      const firstBody = await first.json();
      expect(isSnapshotSet(firstBody)).toBe(true);
      expect(firstBody.agents[0]?.health).toBe('unreachable');
      expect(flakyReads).toBe(1);

      const refreshed = await fetch(`http://127.0.0.1:${h.port}/api/refresh`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
      });
      const refreshedBody = await refreshed.json();
      expect(flakyReads).toBe(2);
      expect(refreshedBody.agents[0]?.health).toBe('ok');
    } finally {
      await h.close();
    }
  });

  it('GET /api/settings 返回默认设置', async () => {
    const res = await fetch(`${base}/api/settings`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ startupMode: 'tray', refreshIntervalSec: 60 });
  });

  it('PUT /api/settings 合法则持久化，非法返回 400', async () => {
    const res = await fetch(`${base}/api/settings`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        startupMode: 'tray', autostart: false, displayMode: 'browser', alwaysOnTop: false,
        refreshIntervalSec: 120, balanceThresholds: { zcode: 5 }, tokenCounterPeriod: 'window',
      }),
    });
    expect(res.status).toBe(200);
    // 落盘核对（配置只由 core 写，docs/02 T14）
    expect(loadSettings(makePaths(tmp)).refreshIntervalSec).toBe(120);

    const bad = await fetch(`${base}/api/settings`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ startupMode: 'tray' }),
    });
    expect(bad.status).toBe(400);
  });

  it('persists a close choice without changing other settings, including after a legacy save', async () => {
    const settings = await (await fetch(`${base}/api/settings`)).json();
    const put = (url: string, value: unknown) => fetch(base + url, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value),
    });
    expect((await put('/api/settings/close-action', 'invalid')).status).toBe(400);
    expect((await put('/api/settings/close-action', 'tray')).ok).toBe(true);
    expect((await put('/api/settings', settings)).ok).toBe(true);
    expect(loadSettings(makePaths(tmp))).toEqual({ ...settings, closeAction: 'tray' });
  });

  it('GET /api/runtime 返回 instanceId/startedAt/port', async () => {
    const res = await fetch(`${base}/api/runtime`);
    const runtime = await res.json();
    expect(runtime.instanceId).toBe(handle.runtime.instanceId);
    expect(runtime.port).toBe(handle.port);
    expect(typeof runtime.startedAt).toBe('string');
  });

  it('未知 API 路径返回 404 JSON', async () => {
    const res = await fetch(`${base}/api/whatever`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not found' });
  });
});

describe('静态托管', () => {
  it('托管 index.html 并对未知路径返回 404', async () => {
    const staticDir = join(tmp, 'static');
    const dataDir = join(tmp, 'data-static');
    mkdirSync(staticDir, { recursive: true });
    writeFileSync(join(staticDir, 'index.html'), '<!doctype html><title>ok</title>');
    const h2 = await startCore({ paths: makePaths(dataDir), desiredPort: 0, staticDir });
    try {
      const page = await fetch(`http://127.0.0.1:${h2.port}/`);
      expect(page.status).toBe(200);
      expect(page.headers.get('content-type')).toContain('text/html');
      expect(page.headers.get('content-security-policy')).toContain("script-src 'self'");
      expect(page.headers.get('content-security-policy')).toContain("img-src 'self' data:");
      expect(page.headers.get('content-security-policy')).toContain("font-src 'self' data:");
      expect(page.headers.get('x-content-type-options')).toBe('nosniff');
      expect(page.headers.get('x-frame-options')).toBe('DENY');
      expect(page.headers.get('referrer-policy')).toBe('no-referrer');
      const missing = await fetch(`http://127.0.0.1:${h2.port}/missing.png`);
      expect(missing.status).toBe(404);
    } finally {
      await h2.close();
    }
  });

  it('静态文件流中途出错时断开连接，不产生未捕获异常', async () => {
    const staticDir = join(tmp, 'static-stream');
    const dataDir = join(tmp, 'data-static-stream');
    mkdirSync(staticDir, { recursive: true });
    writeFileSync(join(staticDir, 'index.html'), '<!doctype html><title>ok</title>');
    const h2 = await startCore({ paths: makePaths(dataDir), desiredPort: 0, staticDir });
    try {
      vi.mocked(createReadStream).mockImplementationOnce((): ReturnType<typeof createReadStream> => {
        const stream = new PassThrough();
        process.nextTick(() => stream.destroy(new Error('read error')));
        return stream as unknown as ReturnType<typeof createReadStream>;
      });
      // 响应头已发出，只能断开连接；error 事件必须被接住
      await expect(fetch(`http://127.0.0.1:${h2.port}/`)).rejects.toThrow();
      expect((await fetch(`http://127.0.0.1:${h2.port}/`)).status).toBe(200);
    } finally {
      vi.mocked(createReadStream).mockClear();
      await h2.close();
    }
  });
});

describe('本机同源门槛（所有 /api/ 路由统一校验）', () => {
  /** 发送带任意 Host/Origin 的原始请求；fetch 不允许可靠地覆盖 Host */
  const raw = (port: number, path: string, method: string, headers: http.RequestOptions['headers']) =>
    new Promise<number>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode ?? 0));
      });
      req.on('error', reject);
      req.end();
    });

  it.each([
    ['POST', '/api/refresh', { host: 'evil.example' }], // DNS 重绑定
    ['GET', '/api/snapshot', { host: 'evil.example' }],
    ['PUT', '/api/credits/mcp', { host: 'evil.example', 'content-type': 'application/json' }],
    ['POST', '/api/refresh', { origin: 'http://evil.example' }], // 跨站简单请求不带预检
    ['GET', '/api/agent-news?toolId=claude-code', { 'sec-fetch-site': 'cross-site' }], // 跨站 GET 不带 Origin
  ])('%s %s %j 返回 403 且不触发取数', async (method, path, headers) => {
    const before = reads;
    expect(await raw(handle.port, path, method, headers)).toBe(403);
    expect(reads).toBe(before);
  });

  it('同源标记与不带该标记的本机请求照常放行', async () => {
    expect(await raw(handle.port, '/api/snapshot', 'GET', { 'sec-fetch-site': 'same-origin' })).toBe(200);
    expect(await raw(handle.port, '/api/snapshot', 'GET', {})).toBe(200);
  });
});

describe('积分 MCP 接口与写请求安全门禁', () => {
  it('移除 PUT /api/credits/mcp，GET 仅返回本地合法配置并脱敏明文，无 JSON 头的写请求返回 403', async () => {
    const paths = makePaths(join(tmp, 'mcp-http'));
    const provider: UsageProvider = {
      id: 'workbuddy', label: 'WorkBuddy',
      async probe() { return { ok: true, credentialType: 'none' }; },
      async read() { return buildMockSnapshot('workbuddy', 'normal'); },
    };
    const h = await startCore({ paths, providers: [provider], staticDir: null, desiredPort: 0 });
    const url = `http://127.0.0.1:${h.port}`;
    try {
      expect(await (await fetch(`${url}/api/credits/mcp`)).json()).toEqual({});
      // HTTP 写入入口已移除，防止经本地 HTTP 注入任意执行命令
      const put = await fetch(`${url}/api/credits/mcp`, {
        method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mcpServers: { good: { command: ['node', 'x.js'] } } }),
      });
      expect(put.status).toBe(404);

      // 本地手写 mcp.json：非法条目与明文 http 远端会被丢弃，手写明文凭据在 GET 中脱敏
      writeFileSync(paths.mcp, JSON.stringify({
        mcpServers: {
          good: { command: ['node', 'x.js'], env: { WORKBUDDY_TOKEN: '${WORKBUDDY_TOKEN}', LITERAL: 'plain-secret' } },
          bad: { command: [] },
          insecureHttp: { type: 'http', url: 'http://example.com/mcp' },
          https: { type: 'http', url: 'https://example.com/mcp', headers: { Authorization: 'Bearer ${AGENTDASH_TOKEN}', 'X-Raw': 'raw-value' } },
        },
      }));
      const loaded = await (await fetch(`${url}/api/credits/mcp`)).json();
      expect(Object.keys(loaded).sort()).toEqual(['good', 'https']);
      expect(loaded.good.env).toEqual({ WORKBUDDY_TOKEN: '${WORKBUDDY_TOKEN}', LITERAL: '[REDACTED]' });
      expect(loaded.https.headers).toEqual({ Authorization: 'Bearer ${AGENTDASH_TOKEN}', 'X-Raw': '[REDACTED]' });

      // 写端点未带 application/json 一律返回 403
      expect((await fetch(`${url}/api/refresh`, { method: 'POST' })).status).toBe(403);
      expect((await fetch(`${url}/api/settings`, { method: 'PUT', body: '{}' })).status).toBe(403);
      expect((await fetch(`${url}/api/credits/mcp/probe`, { method: 'POST', body: '{}' })).status).toBe(403);

      const probe = await (await fetch(`${url}/api/credits/mcp/probe`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ servers: ['unknown'] }),
      })).json();
      expect(probe).toEqual({ servers: [] });
    } finally {
      await h.close();
    }
  });
});

describe('config.json 损坏时不静默重置', () => {
  const provider: UsageProvider = {
    id: 'codex', label: 'Codex',
    async probe() { return { ok: true, credentialType: 'none' }; },
    async read() { return buildMockSnapshot('codex', 'normal'); },
  };

  it.each([
    ['不是合法 JSON', '{ not json'],
    ['不符合设置契约', JSON.stringify({ startupMode: 'tray' })],
  ])('%s：默认设置顶上、原文件改名保留、快照如实上报', async (reason, content) => {
    const paths = makePaths(join(tmp, `config-corrupt-${reason.length}`));
    writeFileSync(paths.config, content);
    const h = await startCore({ paths, providers: [provider], staticDir: null, desiredPort: 0 });
    const url = `http://127.0.0.1:${h.port}`;
    try {
      // 原文件改名留底：后续保存不会覆盖它
      const [backup] = readdirSync(paths.dir).filter((name) => name.startsWith('config.json.corrupt-'));
      expect(readFileSync(join(paths.dir, backup!), 'utf8')).toBe(content);
      expect(await (await fetch(`${url}/api/settings`)).json()).toEqual(defaultSettings());
      const snapshot = await (await fetch(`${url}/api/snapshot`)).json();
      expect(snapshot.errors).toEqual([{ agentId: '(config)', code: 'config-invalid', message: expect.stringContaining(reason) }]);

      // 保存合法设置：写入新的 config.json，错误从快照消失
      const saved = await fetch(`${url}/api/settings`, {
        method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...defaultSettings(), refreshIntervalSec: 30 }),
      });
      expect(saved.status).toBe(200);
      expect(loadSettings(paths).refreshIntervalSec).toBe(30);
      await fetch(`${url}/api/refresh`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      expect((await (await fetch(`${url}/api/snapshot`)).json()).errors).toEqual([]);
    } finally {
      await h.close();
    }
  });

  it('文件不存在 = 首次启动：静默使用默认设置，不上报错误', async () => {
    const h = await startCore({ paths: makePaths(join(tmp, 'config-first-run')), providers: [provider], staticDir: null, desiredPort: 0 });
    try {
      const snapshot = await (await fetch(`http://127.0.0.1:${h.port}/api/snapshot`)).json();
      expect(snapshot.errors).toEqual([]);
    } finally {
      await h.close();
    }
  });
});

describe('Token 账本同步循环', () => {
  it('写锁被其他进程占用时停止自旋：一次快照只触发一轮同步', async () => {
    let syncs = 0;
    // 另一个进程（如 CLI）持有账本写锁：同步拿不到锁，覆盖度一直是 warming
    const busyMeter: TokenMeter = {
      sync: async () => { syncs += 1; },
      query: async (_scope, range) => ({ summaries: [], range, coverage: 'warming', coverageLabel: '',
        syncedAt: null, issues: [{ code: 'checkpoint-writer-busy', count: 1 }] }),
    };
    const provider: UsageProvider = {
      id: 'codex', label: 'Codex',
      async probe() { return { ok: true, credentialType: 'none' }; },
      async read() { return buildMockSnapshot('codex', 'normal'); },
    };
    const h = await startCore({ paths: makePaths(join(tmp, 'writer-busy')), providers: [provider], staticDir: null,
      desiredPort: 0, tokenMeter: busyMeter });
    try {
      await fetch(`http://127.0.0.1:${h.port}/api/snapshot`);
      // 修复前每 50ms 重试一次、持续 30 秒；现在拿不到锁就立即结束本轮
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(syncs).toBe(1);
    } finally {
      await h.close();
    }
  });
});
