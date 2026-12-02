import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { aggregate } from './aggregate.js';
import { buildMockSnapshot } from './providers/mock.js';
import type { AgentSnapshot, UsageProvider } from './types.js';

const tmp = mkdtempSync(join(tmpdir(), 'agentdash-agg-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const provider = (
  id: string,
  impl: (signal: AbortSignal) => Promise<AgentSnapshot> | AgentSnapshot,
): UsageProvider => ({
  id,
  label: id,
  async probe() {
    return { ok: true, credentialType: 'none' };
  },
  read: (signal) => Promise.resolve(impl(signal)),
});

const okSnapshot = (id: string): AgentSnapshot => buildMockSnapshot(id, 'normal');

describe('aggregate（调用隔离 docs/02 §4.3）', () => {
  it('实际读取前先探测，探测失败保留原因与健康态且不调用 read', async () => {
    const read = vi.fn(async () => okSnapshot('codex'));
    const set = await aggregate({
      providers: [{
        ...provider('codex', read),
        async probe() {
          return { ok: false, credentialType: 'none', health: 'auth-required', reason: 'auth.json 不存在' };
        },
      }],
      manualPath: null,
    });
    expect(read).not.toHaveBeenCalled();
    expect(set.agents[0]).toMatchObject({ id: 'codex', health: 'auth-required' });
    expect(set.errors).toContainEqual({ agentId: 'codex', code: 'provider-auth-required', message: 'auth.json 不存在' });
  });

  it('probe 挂起也受 provider 超时隔离', async () => {
    const read = vi.fn(async () => okSnapshot('codex'));
    const set = await aggregate({
      providers: [{ ...provider('codex', read), probe: () => new Promise(() => {}) }],
      manualPath: null,
      providerTimeoutMs: 20,
    });
    expect(set.errors[0]?.code).toBe('provider-timeout');
    expect(read).not.toHaveBeenCalled();
  });

  it('probe 超时后迟到的成功结果不能继续触发 read', async () => {
    let finishProbe!: (value: { ok: boolean; credentialType: 'none' }) => void;
    const read = vi.fn(async () => okSnapshot('codex'));
    const set = await aggregate({
      providers: [{ ...provider('codex', read), probe: () => new Promise((resolve) => { finishProbe = resolve; }) }],
      manualPath: null, providerTimeoutMs: 10,
    });
    finishProbe({ ok: true, credentialType: 'none' });
    await Promise.resolve();
    expect(set.agents[0].health).toBe('unreachable');
    expect(read).not.toHaveBeenCalled();
  });

  it('单个 probe 抛错不影响其余 provider', async () => {
    const set = await aggregate({
      providers: [
        { ...provider('codex', () => okSnapshot('codex')), probe: async () => { throw new Error('probe failed'); } },
        provider('zcode', () => okSnapshot('zcode')),
      ],
      manualPath: null,
    });
    expect(set.agents.map((agent) => agent.health)).toEqual(['unreachable', 'ok']);
    expect(set.errors[0].message).toBe('probe failed');
  });

  it('health ok 但携带 degraded → 快照照常上表，errors 记录降级原因', async () => {
    const degraded = okSnapshot('claude-code');
    degraded.degraded = '额度接口不可达或响应异常，已回退本地数据';
    const set = await aggregate({
      providers: [provider('claude-code', () => degraded)],
      manualPath: null,
    });
    expect(set.agents[0].health).toBe('ok');
    expect(set.errors).toContainEqual({
      agentId: 'claude-code',
      code: 'provider-degraded',
      message: '额度接口不可达或响应异常，已回退本地数据',
    });
  });

  it('health 非 ok 的快照用 degraded 作为具体失败信息', async () => {
    const placeholder = okSnapshot('zcode');
    placeholder.health = 'auth-required';
    placeholder.degraded = '额度接口返回 HTTP 401（凭据可能已失效）';
    const set = await aggregate({
      providers: [provider('zcode', () => placeholder)],
      manualPath: null,
    });
    expect(set.errors).toContainEqual({
      agentId: 'zcode',
      code: 'provider-auth-required',
      message: '额度接口返回 HTTP 401（凭据可能已失效）',
    });
  });

  it('健康快照原样聚合，fetchedAt 为聚合完成时间', async () => {
    const set = await aggregate({
      providers: [provider('a', () => okSnapshot('claude-code')), provider('b', () => okSnapshot('codex'))],
      manualPath: null,
      now: () => Date.parse('2026-11-03T13:30:00+08:00'),
    });
    expect(set.agents).toHaveLength(2);
    expect(set.fetchedAt).toBe('2026-11-03T05:30:00.000Z');
    expect(set.errors).toEqual([]);
  });

  it('单个 provider 抛错不拖垮整体，写入 errors', async () => {
    const set = await aggregate({
      providers: [
        provider('bad', () => { throw new Error('boom'); }),
        provider('good', () => okSnapshot('zcode')),
      ],
      manualPath: null,
    });
    expect(set.agents.map((a) => a.id)).toEqual(['bad', 'zcode']);
    expect(set.agents.find((a) => a.id === 'bad')?.health).toBe('unreachable');
    expect(set.errors).toEqual([
      { agentId: 'bad', code: 'provider-error', message: 'boom' },
    ]);
  });

  it('provider 挂起超时被隔离，整体照常返回', async () => {
    const set = await aggregate({
      providers: [
        provider('hang', () => new Promise<AgentSnapshot>(() => { /* 永不返回 */ })),
        provider('good', () => okSnapshot('codex')),
      ],
      manualPath: null,
      providerTimeoutMs: 50,
    });
    expect(set.agents.map((a) => a.id)).toEqual(['hang', 'codex']);
    expect(set.agents.find((a) => a.id === 'hang')?.health).toBe('unreachable');
    expect(set.errors[0]?.code).toBe('provider-timeout');
  }, 10_000);

  it('onProviderResult 报告成败（供退避记录）', async () => {
    const results: Array<[string, boolean]> = [];
    await aggregate({
      providers: [provider('ok1', () => okSnapshot('claude-code')), provider('bad', () => { throw new Error('x'); })],
      manualPath: null,
      onProviderResult: (id, ok) => results.push([id, ok]),
    });
    expect(results).toEqual([['ok1', true], ['bad', false]]);
  });
});

describe('manual 回退链', () => {
  const manualFile = join(tmp, 'manual.json');

  it('probe 不可用时也回退 manual 并保留探测原因', async () => {
    const file = join(tmp, 'probe-manual.json');
    writeFileSync(file, JSON.stringify({ codex: {
      primary: okSnapshot('codex').primary, updatedAt: '2026-11-03T09:00:00+08:00',
    } }));
    const read = vi.fn(async () => okSnapshot('codex'));
    const set = await aggregate({
      providers: [{ ...provider('codex', read), probe: async () => ({
        ok: false, credentialType: 'none', health: 'auth-required', reason: '缺少登录凭据',
      }) }],
      manualPath: file,
    });
    expect(set.agents[0]).toMatchObject({ health: 'ok', source: 'manual' });
    expect(set.errors.map((error) => error.code)).toEqual(['provider-auth-required', 'manual-fallback']);
    expect(read).not.toHaveBeenCalled();
  });

  it('自动读取失败 → 回退 manual，source 如实标注', async () => {
    writeFileSync(manualFile, JSON.stringify({
      'claude-code': {
        primary: { kind: 'ratio', ratio: 0.7, remaining: null, limit: null, unit: 'pct',
          resetsAt: null, window: { kind: 'fiveHour', durationMs: null, startsAt: null } },
        updatedAt: '2026-11-03T09:00:00+08:00',
      },
      'custom-agent': {
        primary: { kind: 'absolute', value: 3, unit: 'usd', threshold: null },
        updatedAt: '2026-11-03T08:00:00+08:00',
      },
    }));
    const set = await aggregate({
      providers: [
        provider('claude-code', () => { throw new Error('unreachable'); }),
        provider('codex', () => okSnapshot('codex')),
      ],
      manualPath: manualFile,
    });
    const fallback = set.agents.find((a) => a.id === 'claude-code');
    expect(set.agents.filter((a) => a.id === 'claude-code')).toHaveLength(1);
    expect(fallback?.source).toBe('manual');
    expect(fallback?.fetchedAt).toBe('2026-11-03T09:00:00+08:00');
    // manual-only agent 也上表盘
    const custom = set.agents.find((a) => a.id === 'custom-agent');
    expect(custom?.source).toBe('manual');
    expect(set.errors.some((e) => e.code === 'manual-fallback' && e.agentId === 'claude-code')).toBe(true);
  });

  it('自动健康时优先于 manual', async () => {
    const set = await aggregate({
      providers: [provider('claude-code', () => okSnapshot('claude-code'))],
      manualPath: manualFile,
    });
    expect(set.agents[0]?.source).toBe('mock');
    expect(set.errors.filter((e) => e.code === 'manual-fallback')).toEqual([]);
    // custom-agent 没有 provider，仍上表盘
    expect(set.agents.some((a) => a.id === 'custom-agent')).toBe(true);
  });

  it('manual.json 结构非法 → 报错并忽略', async () => {
    writeFileSync(manualFile, '{"claude-code": {"primary": 42}}');
    const set = await aggregate({
      providers: [provider('claude-code', () => { throw new Error('down'); })],
      manualPath: manualFile,
    });
    expect(set.agents).toHaveLength(1);
    expect(set.agents[0]).toMatchObject({ id: 'claude-code', health: 'unreachable', source: 'api' });
    expect(set.errors.some((e) => e.code === 'manual-invalid')).toBe(true);
    expect(set.errors.some((e) => e.code === 'provider-error')).toBe(true);
  });

  it('manual.json 语法错误 → 同样上报，不再被当成「未使用手动通道」', async () => {
    writeFileSync(manualFile, '{"claude-code": ');
    const set = await aggregate({
      providers: [provider('claude-code', () => okSnapshot('claude-code'))],
      manualPath: manualFile,
    });
    expect(set.errors).toContainEqual({
      agentId: '(manual)', code: 'manual-invalid', message: 'manual.json 不是合法 JSON，已忽略全部条目',
    });
  });

  it('health 非 ok 且 manual 存在时只保留 manual，不重复同 id', async () => {
    const authFile = join(tmp, 'manual-auth.json');
    writeFileSync(authFile, JSON.stringify({
      'claude-code': {
        primary: { kind: 'ratio', ratio: 0.7, remaining: null, limit: null, unit: 'pct',
          resetsAt: null, window: { kind: 'fiveHour', durationMs: null, startsAt: null } },
        updatedAt: '2026-11-03T09:00:00+08:00',
      },
    }));
    const set = await aggregate({
      providers: [provider('claude-code', () => ({ ...okSnapshot('claude-code'), health: 'auth-required' }))],
      manualPath: authFile,
    });
    expect(set.agents.filter((a) => a.id === 'claude-code')).toHaveLength(1);
    expect(set.agents[0]?.source).toBe('manual');
    expect(set.errors.some((e) => e.code === 'provider-auth-required')).toBe(true);
    expect(set.errors.some((e) => e.code === 'manual-fallback')).toBe(true);
  });
});

describe('退避跳过与旧快照沿用', () => {
  it('skip 的 provider 沿用 carry，不调用 read', async () => {
    let readCalled = false;
    const probe = vi.fn(async () => ({ ok: true, credentialType: 'none' as const }));
    const set = await aggregate({
      providers: [{ ...provider('claude-code', () => { readCalled = true; return okSnapshot('claude-code'); }), probe }],
      manualPath: null,
      skip: new Set(['claude-code']),
      carry: new Map([['claude-code', { ...okSnapshot('claude-code'), fetchedAt: '2026-11-03T08:00:00+08:00' }]]),
    });
    expect(readCalled).toBe(false);
    expect(probe).not.toHaveBeenCalled();
    expect(set.agents[0]?.fetchedAt).toBe('2026-11-03T08:00:00+08:00');
    expect(set.errors).toEqual([]);
  });

  it('skip 且无旧快照 → 如实报错，不编数据', async () => {
    const set = await aggregate({
      providers: [provider('claude-code', () => okSnapshot('claude-code'))],
      manualPath: null,
      skip: new Set(['claude-code']),
    });
    expect(set.agents).toHaveLength(1);
    expect(set.agents[0]).toMatchObject({ id: 'claude-code', health: 'no-data' });
    expect(set.errors[0]?.code).toBe('provider-backoff');
  });

  it('占位快照标记 hasReading=false，且不会作为「上次读数」沿用', async () => {
    const failing = provider('claude-code', () => { throw new Error('down'); });
    const first = await aggregate({ providers: [failing], manualPath: null });
    expect(first.agents[0]).toMatchObject({ health: 'unreachable', hasReading: false });

    // carry 里只有占位快照：再次失败时给出新的占位，不能标成「沿用上次读数」
    const second = await aggregate({ providers: [failing], manualPath: null,
      carry: new Map(first.agents.map((agent) => [agent.id, agent])) });
    expect(second.agents[0]).toMatchObject({ health: 'unreachable', hasReading: false });
    expect(second.agents[0]?.degraded).toBeUndefined();

    // 真实读数仍照常沿用（mock 来源按设计不沿用，这里改成 api 来源）
    const retained = await aggregate({ providers: [failing], manualPath: null,
      carry: new Map([['claude-code', { ...okSnapshot('claude-code'), source: 'api' }]]) });
    expect(retained.agents[0]?.degraded).toBe('Latest query failed; retaining previous reading');
  });
});
