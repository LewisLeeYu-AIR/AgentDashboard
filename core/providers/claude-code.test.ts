// claude-code provider 单测：按 ~/.claude/settings.json 自动识别
// DeepSeek / Kimi / 智谱 三种额度源（不发真实请求）。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  createClaudeProvider,
  fetchClaudeQuota,
  parseDeepSeekBalance,
  readClaudeQuotaSource,
  resolveClaudeQuotaSource,
  type ClaudeProviderPaths,
  type FetchLike,
} from './claude-code.js';
import { parseKimiQuota, parseZhipuQuota } from './coding-plan.js';
import { startOfDay, startOfWeek } from '../normalize.js';

const ROOT = mkdtempSync(join(tmpdir(), 'agentdash-claude-'));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

const NOW = Date.parse('2026-11-04T12:00:00.000Z');
const now = () => NOW;

function makePaths(): ClaudeProviderPaths & { settings(value: unknown): void } {
  const dir = mkdtempSync(join(ROOT, 'case-'));
  const projectsDir = join(dir, 'projects');
  mkdirSync(projectsDir, { recursive: true });
  const settingsPath = join(dir, 'settings.json');
  return {
    projectsDir,
    settingsPath,
    manualPath: null,
    settings(value: unknown) {
      writeFileSync(settingsPath, JSON.stringify(value));
    },
  };
}

function deepseekSettings(): unknown {
  return {
    env: {
      ANTHROPIC_AUTH_TOKEN: 'sk-test',
      ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic',
    },
  };
}

function settingsFor(baseUrl: string, token = 'sk-test'): unknown {
  return { env: { ANTHROPIC_AUTH_TOKEN: token, ANTHROPIC_BASE_URL: baseUrl } };
}

const okFetch = (body: unknown): FetchLike => async () => ({
  ok: true,
  status: 200,
  json: async () => body,
});

function routedFetch(
  routes: Record<string, unknown>,
  seen?: Array<{ url: string; auth: string }>,
): FetchLike {
  return async (url, init) => {
    seen?.push({ url, auth: init?.headers?.['Authorization'] ?? '' });
    if (!(url in routes)) throw new Error(`unexpected url: ${url}`);
    return { ok: true, status: 200, json: async () => routes[url] };
  };
}

const BALANCE = {
  is_available: true,
  balance_infos: [
    { currency: 'CNY', total_balance: '13.09', granted_balance: '0.00', topped_up_balance: '13.09' },
  ],
};

const ZHIPU_QUOTA = {
  code: 200,
  msg: 'Operation successful',
  success: true,
  data: {
    level: 'lite',
    limits: [
      { type: 'CREDIT_LIMIT', unit: 3, number: 5, percentage: 41, nextResetTime: 1_793_800_861_514 },
      { type: 'CREDIT_LIMIT', unit: 6, number: 1, percentage: 28, nextResetTime: 1_794_368_885_968 },
    ],
  },
};

const KIMI_QUOTA = {
  limits: [{
    window: { duration: 300, timeUnit: 'TIME_UNIT_MINUTE' },
    detail: { limit: '100', used: '13', remaining: '87', resetTime: '2026-11-04T17:13:28.555Z' },
  }],
  usages: {
    limit_5h: { used_ratio: 0.1285, reset_time: '2026-11-04T17:13:28Z' },
    limit_month_total: { used_ratio: 0.3549, reset_time: '2026-11-19T00:00:00Z' },
  },
};

describe('额度源识别', () => {
  it('按 base URL 识别 DeepSeek / Kimi / 智谱', () => {
    expect(resolveClaudeQuotaSource(settingsFor('https://api.deepseek.com/anthropic'))?.kind)
      .toBe('deepseek');
    expect(resolveClaudeQuotaSource(settingsFor('https://api.kimi.com/coding/'))?.kind)
      .toBe('kimi');
    expect(resolveClaudeQuotaSource(settingsFor('https://open.bigmodel.cn/api/anthropic'))?.kind)
      .toBe('zhipu');
    expect(resolveClaudeQuotaSource(settingsFor('https://api.z.ai/api/anthropic'))?.kind)
      .toBe('zhipu');
  });

  it('官方 Anthropic 地址或缺少 token → 不识别（走 token 计数）', () => {
    expect(resolveClaudeQuotaSource(settingsFor('https://api.anthropic.com'))).toBeNull();
    expect(resolveClaudeQuotaSource({
      env: { ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic' },
    })).toBeNull();
  });

  it('读取 settings 文件；缺失/损坏 → null', () => {
    const p = makePaths();
    p.settings(settingsFor('https://api.kimi.com/coding/'));
    expect(readClaudeQuotaSource(p.settingsPath)).toEqual({
      kind: 'kimi',
      token: 'sk-test',
      baseUrl: 'https://api.kimi.com/coding/',
    });
    expect(readClaudeQuotaSource(join(ROOT, 'missing-settings.json'))).toBeNull();
  });
});

describe('DeepSeek 余额解析', () => {
  it('优先 CNY 并用 total_balance', () => {
    expect(parseDeepSeekBalance(BALANCE)).toBe(13.09);
  });

  it('is_available=false 仍显示真实余额；结构不符 → null', () => {
    expect(parseDeepSeekBalance({ ...BALANCE, is_available: false })).toBe(13.09);
    expect(parseDeepSeekBalance({ balance_infos: [{ currency: 'CNY', total_balance: '0.00' }] })).toBe(0);
    expect(parseDeepSeekBalance({ balance_infos: 'oops' })).toBeNull();
    expect(parseDeepSeekBalance({ balance_infos: [{ currency: 'CNY', total_balance: 'x' }] })).toBeNull();
  });

  it('请求 /user/balance 且携带 Bearer token', async () => {
    let seenUrl = '';
    let seenAuth = '';
    const fetchImpl: FetchLike = async (url, init) => {
      seenUrl = url;
      seenAuth = init?.headers?.['Authorization'] ?? '';
      return { ok: true, status: 200, json: async () => BALANCE };
    };
    const result = await fetchClaudeQuota(
      { kind: 'deepseek', token: 'sk-test', baseUrl: 'https://api.deepseek.com/anthropic' },
      undefined,
      fetchImpl,
    );
    expect(result.failure).toBeNull();
    expect(result.reading?.primary.kind).toBe('absolute');
    if (!result.reading || result.reading.primary.kind !== 'absolute') throw new Error('primary 应为 absolute');
    expect(result.reading.primary.value).toBe(13.09);
    expect(seenUrl).toBe('https://api.deepseek.com/user/balance');
    expect(seenAuth).toBe('Bearer sk-test');
  });
});

describe('Kimi 额度', () => {
  it('5h 取 detail 剩余，月取 usages.limit_month_total（used_ratio 为已用）', () => {
    const meters = parseKimiQuota(KIMI_QUOTA);
    expect(meters).not.toBeNull();
    if (!meters) throw new Error('unreachable');
    expect(meters.primary.ratio).toBeCloseTo(0.87);
    expect(meters.primary.window.kind).toBe('fiveHour');
    expect(meters.primary.window.durationMs).toBe(18_000_000);
    expect(meters.primary.resetsAt).toBe('2026-11-04T17:13:28.555Z');
    expect(meters.secondary?.ratio).toBeCloseTo(0.6451);
    expect(meters.secondary?.window.kind).toBe('monthly');
    expect(meters.secondary?.window.durationMs).toBeNull();
  });

  it('detail 缺失时回落 usages.limit_5h.used_ratio', () => {
    const meters = parseKimiQuota({
      usages: { limit_5h: { used_ratio: 0.1285, reset_time: '2026-11-04T17:13:28Z' } },
    });
    expect(meters?.primary.ratio).toBeCloseTo(0.8715);
  });

  it('limits 含多个窗口时跳过远期重置的条目（5h 不被周/月条目抢占）', () => {
    const meters = parseKimiQuota({
      limits: [
        // 排在前面但 20 天后才重置：不是 5h 窗口
        {
          window: { duration: 10080, timeUnit: 'TIME_UNIT_MINUTE' },
          detail: { limit: '1000', used: '900', remaining: '100', resetTime: '2026-11-24T00:00:00Z' },
        },
        {
          window: { duration: 300, timeUnit: 'TIME_UNIT_MINUTE' },
          detail: { limit: '100', used: '13', remaining: '87', resetTime: '2026-11-04T17:13:28.555Z' },
        },
      ],
      usages: { limit_month_total: { used_ratio: 0.5, reset_time: '2026-11-19T00:00:00Z' } },
    }, NOW);
    expect(meters).not.toBeNull();
    if (!meters) throw new Error('unreachable');
    expect(meters.primary.ratio).toBeCloseTo(0.87);
    expect(meters.primary.window.kind).toBe('fiveHour');
    expect(meters.primary.resetsAt).toBe('2026-11-04T17:13:28.555Z');
  });

  it('请求 /coding/v1/usages 且携带 Bearer token', async () => {
    const p = makePaths();
    p.settings(settingsFor('https://api.kimi.com/coding/'));
    const seen: Array<{ url: string; auth: string }> = [];
    const snap = await createClaudeProvider(
      p,
      now,
      routedFetch({ 'https://api.kimi.com/coding/v1/usages': KIMI_QUOTA }, seen),
    ).read();

    expect(seen).toEqual([{
      url: 'https://api.kimi.com/coding/v1/usages',
      auth: 'Bearer sk-test',
    }]);
    expect(snap.health).toBe('ok');
    expect(snap.primary.kind).toBe('ratio');
    if (snap.primary.kind !== 'ratio') throw new Error('primary 应为 ratio');
    expect(snap.primary.ratio).toBeCloseTo(0.87);
    expect(snap.secondary?.kind).toBe('ratio');
    expect(snap.fetchedAt).toBe(new Date(NOW).toISOString());
  });
});

describe('智谱额度', () => {
  it('unit=3 → 5h、unit=6 → 周；percentage 是已用百分比', () => {
    const meters = parseZhipuQuota(ZHIPU_QUOTA);
    expect(meters).not.toBeNull();
    if (!meters) throw new Error('unreachable');
    expect(meters.primary.ratio).toBeCloseTo(0.59);
    expect(meters.primary.window.kind).toBe('fiveHour');
    expect(meters.primary.window.durationMs).toBe(18_000_000);
    expect(meters.secondary?.ratio).toBeCloseTo(0.72);
    expect(meters.secondary?.window.kind).toBe('weekly');
  });

  it('请求 quota/limit 时 Authorization 用原始 key（不加 Bearer）', async () => {
    const p = makePaths();
    p.settings(settingsFor('https://open.bigmodel.cn/api/anthropic'));
    const seen: Array<{ url: string; auth: string }> = [];
    const snap = await createClaudeProvider(
      p,
      now,
      routedFetch({ 'https://open.bigmodel.cn/api/monitor/usage/quota/limit': ZHIPU_QUOTA }, seen),
    ).read();

    expect(seen).toEqual([{
      url: 'https://open.bigmodel.cn/api/monitor/usage/quota/limit',
      auth: 'sk-test',
    }]);
    expect(snap.health).toBe('ok');
    if (snap.primary.kind !== 'ratio') throw new Error('primary 应为 ratio');
    expect(snap.primary.ratio).toBeCloseTo(0.59);
  });

  it('无 Coding Plan → 回落账户余额', async () => {
    const source = {
      kind: 'zhipu' as const,
      token: 'sk-test',
      baseUrl: 'https://open.bigmodel.cn/api/anthropic',
    };
    const seen: Array<{ url: string; auth: string }> = [];
    const reading = await fetchClaudeQuota(
      source,
      undefined,
      routedFetch({
        'https://open.bigmodel.cn/api/monitor/usage/quota/limit': {
          code: 500, msg: '当前用户不存在coding plan', success: false,
        },
        'https://open.bigmodel.cn/api/biz/account/query-customer-account-report': {
          code: 200, success: true, data: { availableBalance: 42.5, balance: 50 },
        },
      }, seen),
    );
    expect(seen.map((entry) => entry.url)).toEqual([
      'https://open.bigmodel.cn/api/monitor/usage/quota/limit',
      'https://open.bigmodel.cn/api/biz/account/query-customer-account-report',
    ]);
    expect(reading.reading?.primary.kind).toBe('absolute');
    if (!reading.reading || reading.reading.primary.kind !== 'absolute') throw new Error('primary 应为 absolute');
    expect(reading.reading.primary.value).toBe(42.5);
    expect(reading.reading.secondary).toBeNull();
  });

  it('quota 接口 401 → failure=auth（凭据失效不冒充网络问题）', async () => {
    const fetchImpl: FetchLike = async () => ({
      ok: false,
      status: 401,
      json: async () => ({}),
    });
    const result = await fetchClaudeQuota(
      {
        kind: 'zhipu',
        token: 'sk-bad',
        baseUrl: 'https://open.bigmodel.cn/api/anthropic',
      },
      undefined,
      fetchImpl,
    );
    expect(result.reading).toBeNull();
    expect(result.failure).toBe('auth');
  });

  it('智谱业务层 401（HTTP 200 + code 401）→ failure=auth（2026-11-07 实测形状）', async () => {
    const result = await fetchClaudeQuota(
      {
        kind: 'zhipu',
        token: 'sk-bad',
        baseUrl: 'https://open.bigmodel.cn/api/anthropic',
      },
      undefined,
      okFetch({ code: 401, msg: '令牌已过期或验证不正确', success: false }),
    );
    expect(result.reading).toBeNull();
    expect(result.failure).toBe('auth');
  });
});

describe('provider read', () => {
  it.each(['day', 'week', 'window', 'auto'] as const)('按 %s 口径重新统计真实日志，AUTO 跟随接口额度窗口', async (period) => {
    const p = makePaths();
    const localNow = new Date(2026, 10, 4, 16).getTime();
    const windowStart = localNow - 2 * 3600_000;
    p.settings(settingsFor('https://api.kimi.com/coding'));
    const records = [
      { uuid: 'before-week', at: startOfWeek(localNow) - 60_000, tokens: 1000 },
      { uuid: 'yesterday', at: startOfDay(localNow) - 60_000, tokens: 100 },
      { uuid: 'morning', at: startOfDay(localNow) + 60_000, tokens: 20 },
      { uuid: 'in-window', at: localNow - 60_000, tokens: 1 },
      { uuid: 'in-window', at: localNow - 60_000, tokens: 3 },
    ];
    writeFileSync(join(p.projectsDir, 'session.jsonl'), records.map((record) => JSON.stringify({
      uuid: record.uuid, timestamp: new Date(record.at).toISOString(),
      message: { usage: { input_tokens: record.tokens } },
    })).join('\n'));
    const quota = { usages: {
      limit_5h: { used_ratio: 0.2, reset_time: new Date(windowStart + 5 * 3600_000).toISOString() },
    } };
    const snap = await createClaudeProvider(p, () => localNow, okFetch(quota))
      .read(new AbortController().signal, { tokenCounterPeriod: period });
    const expectedPeriod = period === 'auto' ? 'window' : period;
    expect(snap.burn).toMatchObject({ period: expectedPeriod, value: { day: 23, week: 123, window: 3 }[expectedPeriod] });
  });

  it('显式选择窗口但起点未知时不冒充本周数据', async () => {
    const p = makePaths();
    p.settings(deepseekSettings());
    writeFileSync(join(p.projectsDir, 'session.jsonl'), JSON.stringify({
      uuid: 'u1', timestamp: new Date(NOW).toISOString(), message: { usage: { input_tokens: 12 } },
    }));
    const snap = await createClaudeProvider(p, now, okFetch(BALANCE))
      .read(new AbortController().signal, { tokenCounterPeriod: 'window' });
    expect(snap.health).toBe('ok');
    expect(snap.burn).toBeNull();
  });

  it('DeepSeek 可用时主表为余额，fetchedAt 取本次读取时间', async () => {
    const p = makePaths();
    p.settings(deepseekSettings());
    const snap = await createClaudeProvider(p, now, okFetch(BALANCE)).read();

    expect(snap.health).toBe('ok');
    expect(snap.source).toBe('api');
    expect(snap.primary.kind).toBe('absolute');
    if (snap.primary.kind !== 'absolute') throw new Error('primary 应为 absolute');
    expect(snap.primary.value).toBe(13.09);
    expect(snap.primary.unit).toBe('cny');
    expect(snap.primary.threshold).toBeNull();
    expect(snap.secondary).toBeNull();
    expect(snap.burn).toBeNull();
    expect(snap.fetchedAt).toBe(new Date(NOW).toISOString());
  });

  it('余额查询失败且无本地日志 → no-data（不伪造余额）', async () => {
    const p = makePaths();
    p.settings(deepseekSettings());
    const failing: FetchLike = async () => {
      throw new Error('network down');
    };
    const snap = await createClaudeProvider(p, now, failing).read();
    expect(snap.health).toBe('no-data');
  });

  it('DeepSeek 401 且有本地日志 → 降级 token 计数并携带 degraded 说明', async () => {
    const p = makePaths();
    p.settings(deepseekSettings());
    writeFileSync(join(p.projectsDir, 'session.jsonl'), JSON.stringify({
      uuid: 'u1', timestamp: new Date(NOW - 60_000).toISOString(),
      message: { usage: { input_tokens: 50 } },
    }));
    const unauthorized: FetchLike = async () => ({ ok: false, status: 401, json: async () => ({}) });
    const snap = await createClaudeProvider(p, now, unauthorized).read();

    expect(snap.health).toBe('ok');
    expect(snap.primary.kind).toBe('absolute');
    expect(snap.degraded).toContain('拒绝访问');
  });

  it('额度接口 401 且有手动录入 → 回退 manual，source 如实标为 manual', async () => {
    const p = makePaths();
    p.settings(deepseekSettings());
    // 有本地日志时 provider 自己合并 manual（不走聚合层回退），这条路径的 source 必须如实
    writeFileSync(join(p.projectsDir, 'session.jsonl'), JSON.stringify({
      uuid: 'u1', timestamp: new Date(NOW - 60_000).toISOString(), message: { usage: { input_tokens: 50 } },
    }));
    const manualPath = join(p.projectsDir, '..', 'manual.json');
    writeFileSync(manualPath, JSON.stringify({
      'claude-code': {
        updatedAt: new Date(NOW - 60_000).toISOString(),
        primary: { kind: 'ratio', ratio: 0.4, remaining: null, limit: null, unit: 'pct', resetsAt: null,
          window: { kind: 'weekly', durationMs: null, startsAt: null } },
      },
    }));
    const unauthorized: FetchLike = async () => ({ ok: false, status: 401, json: async () => ({}) });
    const snap = await createClaudeProvider({ ...p, manualPath }, now, unauthorized).read();

    expect(snap.health).toBe('ok');
    expect(snap.primary).toMatchObject({ kind: 'ratio', ratio: 0.4 });
    expect(snap.source).toBe('manual');
    expect(snap.degraded).toContain('拒绝访问');
  });

  it('DeepSeek 401 且无本地日志 → no-data 快照仍说明凭据被拒', async () => {
    const p = makePaths();
    p.settings(deepseekSettings());
    const unauthorized: FetchLike = async () => ({ ok: false, status: 401, json: async () => ({}) });
    const snap = await createClaudeProvider(p, now, unauthorized).read();
    expect(snap.health).toBe('no-data');
    expect(snap.degraded).toContain('拒绝访问');
  });

  it('未接 DeepSeek 时保持原 token 计数降级路径', async () => {
    const p = makePaths();
    p.settings({ env: { ANTHROPIC_BASE_URL: 'https://api.anthropic.com' } });
    const line = {
      uuid: 'u1',
      timestamp: new Date(NOW - 60_000).toISOString(),
      message: { usage: { input_tokens: 100, output_tokens: 20 } },
    };
    writeFileSync(join(p.projectsDir, 'session.jsonl'), `${JSON.stringify(line)}\n`);
    const snap = await createClaudeProvider(p, now, okFetch(BALANCE)).read();

    expect(snap.health).toBe('ok');
    expect(snap.primary.kind).toBe('absolute');
    if (snap.primary.kind !== 'absolute') throw new Error('primary 应为 absolute');
    expect(snap.primary.unit).toBe('token');
    expect(snap.primary.value).toBe(120);
    expect(snap.burn?.value).toBe(120);
  });
});
