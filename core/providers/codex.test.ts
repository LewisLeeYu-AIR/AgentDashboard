// codex provider 单测（M4-2 + app-server 实时通道）：
// rollout 兜底读取映射、多文件择新、健康态、尾部读取边界；
// app-server 响应解析（窗口映射 + 重置权益）与双通道回退。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, utimesSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createCodexProvider,
  defaultCodexPaths,
  findLatestRateLimits,
  parseAppServerRateLimits,
  readViaAppServer,
  type CodexProviderPaths,
  type RateLimitsReading,
} from './codex.js';

// 默认透传真实 child_process；单个用例再替换 spawn。
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});

const ROOT = mkdtempSync(join(tmpdir(), 'agentdash-codex-'));

// 假的 npm 启动器：readViaAppServer 先在 PATH 里解析 codex 入口，找不到就直接跳过 app-server 通道。
// 未安装 Codex 的机器（如 CI 运行器）上，依赖真实命令的用例会既不 spawn 也不挂管道监听。
// 这里只在本文件内把假的 codex.cmd / codex.js 前置到 PATH；vitest 按文件隔离进程，不影响其他用例。
const FAKE_BIN = join(ROOT, 'bin');
mkdirSync(FAKE_BIN);
writeFileSync(join(FAKE_BIN, 'codex.cmd'), '@echo off\r\nnode "%dp0%\\codex.js" %*\r\n');
writeFileSync(join(FAKE_BIN, 'codex.js'), '');
const REAL_PATH = process.env['PATH'] ?? process.env['Path'] ?? '';
beforeAll(() => {
  process.env['PATH'] = `${FAKE_BIN}${delimiter}${REAL_PATH}`;
});

afterAll(() => {
  process.env['PATH'] = REAL_PATH;
  rmSync(ROOT, { recursive: true, force: true });
});

/** 测试专用构造：app-server 通道固定返回 null，走 rollout 兜底路径（避免真拉起 codex） */
const createTestProvider = (p: CodexProviderPaths) =>
  createCodexProvider(p, { readRealtime: async () => null });

function makePaths(): CodexProviderPaths & { write(file: string, lines: unknown[], mtimeMs?: number): void } {
  const dir = mkdtempSync(join(ROOT, 'case-'));
  const sessionsDir = join(dir, 'sessions');
  mkdirSync(sessionsDir, { recursive: true });
  return {
    sessionsDir,
    authFile: join(dir, 'auth.json'),
    write(file: string, lines: unknown[], mtimeMs?: number) {
      const full = join(sessionsDir, file);
      mkdirSync(join(full, '..'), { recursive: true });
      writeFileSync(full, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
      if (mtimeMs !== undefined) utimesSync(full, new Date(mtimeMs), new Date(mtimeMs));
    },
  };
}

function tokenCountLine(overrides?: { rateLimits?: Record<string, unknown> | null; timestamp?: string }) {
  return {
    timestamp: overrides?.timestamp ?? '2026-11-04T02:00:00.000Z',
    type: 'event_msg',
    payload: {
      type: 'token_count',
      info: { total_token_usage: { total_tokens: 100 } },
      ...(overrides?.rateLimits === null ? {} : { rate_limits: overrides?.rateLimits }),
    },
  };
}

const NORMAL_LIMITS = {
  limit_id: 'primary',
  plan_type: 'chatgpt',
  primary: { used_percent: 41.5, window_minutes: 300, resets_at: 1_793_800_000 },
  secondary: { used_percent: 63, window_minutes: 10_080, resets_at: 1_794_000_000 },
  credits: { unlimited: true },
};

describe('probe', () => {
  it('auth.json 存在 → oauth（不读内容）', async () => {
    const p = makePaths();
    writeFileSync(p.authFile, '{}');
    const r = await createTestProvider(p).probe();
    expect(r).toEqual({ ok: true, credentialType: 'oauth' });
  });

  it('auth.json 缺失但配置目录存在 → auth-required', async () => {
    const p = makePaths();
    const r = await createTestProvider(p).probe();
    expect(r.credentialType).toBe('none');
    expect(r.ok).toBe(false);
    expect(r.health).toBe('auth-required');
  });

  it('全新空白机（配置目录与 sessions 均不存在）→ no-data，不误报需登录；并遵循 CODEX_HOME', async () => {
    const missingRoot = join(ROOT, 'never-installed-codex');
    const paths = defaultCodexPaths({ CODEX_HOME: missingRoot });
    expect(paths.authFile).toBe(join(missingRoot, 'auth.json'));
    const probe = await createTestProvider(paths).probe();
    expect(probe).toMatchObject({ ok: false, credentialType: 'none', health: 'no-data' });
    const snap = await createTestProvider(paths).read(new AbortController().signal);
    expect(snap.health).toBe('no-data');
  });
});

describe('read 健康态', () => {
  it('未登录 → auth-required 占位', async () => {
    const p = makePaths();
    p.write('rollout-a.jsonl', [tokenCountLine({ rateLimits: NORMAL_LIMITS })]);
    const snap = await createTestProvider(p).read();
    expect(snap.health).toBe('auth-required');
    expect(snap.source).toBe('api');
  });

  it('已登录但无 sessions 数据 → no-data', async () => {
    const p = makePaths();
    writeFileSync(p.authFile, '{}');
    const snap = await createTestProvider(p).read();
    expect(snap.health).toBe('no-data');
  });
});

describe('read 数据映射', () => {
  it('primary/secondary 双窗口按契约映射', async () => {
    const p = makePaths();
    writeFileSync(p.authFile, '{}');
    p.write('rollout-a.jsonl', [tokenCountLine({ rateLimits: NORMAL_LIMITS })]);
    const snap = await createTestProvider(p).read();

    expect(snap.health).toBe('ok');
    expect(snap.source).toBe('api');
    // fetchedAt 用数据行自身时间戳（表达真实年龄，renderer 据此推导新鲜度）
    expect(snap.fetchedAt).toBe('2026-11-04T02:00:00.000Z');

    const pri = snap.primary;
    if (pri.kind !== 'ratio') throw new Error('primary 应为 ratio');
    expect(pri.ratio).toBeCloseTo(0.585);
    expect(pri.unit).toBe('pct');
    expect(pri.resetsAt).toBe(new Date(1_793_800_000 * 1000).toISOString());
    expect(pri.window.kind).toBe('fiveHour');
    expect(pri.window.durationMs).toBe(18_000_000);
    // startsAt 由 resetsAt - durationMs 倒推
    expect(pri.window.startsAt).toBe(new Date(1_793_800_000 * 1000 - 18_000_000).toISOString());

    const sec = snap.secondary;
    if (!sec || sec.kind !== 'ratio') throw new Error('secondary 应为 ratio');
    expect(sec.ratio).toBeCloseTo(0.37);
    expect(sec.window.kind).toBe('weekly');
    expect(sec.window.durationMs).toBe(604_800_000);

    // 语义未验证的字段不伪造
    expect(snap.burn).toBeNull();
    expect(snap.reset).toBeNull();
  });

  it('行 timestamp 缺失 → fetchedAt 回退文件 mtime', async () => {
    const p = makePaths();
    writeFileSync(p.authFile, '{}');
    const mtime = Date.parse('2026-11-03T10:00:00.000Z');
    p.write(
      'rollout-a.jsonl',
      [{ ...tokenCountLine({ rateLimits: NORMAL_LIMITS }), timestamp: undefined }],
      mtime,
    );
    const snap = await createTestProvider(p).read();
    expect(snap.fetchedAt).toBe(new Date(mtime).toISOString());
  });

  it('window_minutes 非 5h/周 → 如实标 custom', async () => {
    const p = makePaths();
    writeFileSync(p.authFile, '{}');
    p.write('rollout-a.jsonl', [
      tokenCountLine({
        rateLimits: { primary: { used_percent: 10, window_minutes: 720, resets_at: 1_793_800_000 } },
      }),
    ]);
    const snap = await createTestProvider(p).read();
    expect(snap.primary.window.kind).toBe('custom');
  });

  it('primary 缺 used_percent 的行不作数；取最后一条合法行', async () => {
    const p = makePaths();
    writeFileSync(p.authFile, '{}');
    p.write('rollout-a.jsonl', [
      tokenCountLine({ rateLimits: { primary: { window_minutes: 300, resets_at: 1 } } }), // 无 used_percent
      tokenCountLine({ rateLimits: NORMAL_LIMITS }),
      tokenCountLine({ rateLimits: { primary: { used_percent: 5, window_minutes: 300, resets_at: 1_793_800_000 } } }),
    ]);
    const snap = await createTestProvider(p).read();
    if (snap.primary.kind !== 'ratio') throw new Error('unreachable');
    expect(snap.primary.ratio).toBeCloseTo(0.95); // 最后一条（已用 5% → 剩余 95%），不是 41.5%
  });
});

describe('多文件择新', () => {
  it('最新文件无 rate_limits 时用次新文件的数据', async () => {
    const p = makePaths();
    p.write('2026/11/rollout-old.jsonl', [tokenCountLine({ rateLimits: NORMAL_LIMITS })], 1_000);
    p.write('2026/11/rollout-new.jsonl', [tokenCountLine({ rateLimits: null })], 2_000);
    const reading = await findLatestRateLimits(p);
    expect(reading).not.toBeNull();
    expect(reading?.fetchedAt).toBe('2026-11-04T02:00:00.000Z');
  });

  it('真实三层日期目录 sessions/yyyy/mm/dd/ 下的文件可被找到', async () => {
    const p = makePaths();
    p.write('2026/11/02/rollout-deep.jsonl', [tokenCountLine({ rateLimits: NORMAL_LIMITS })]);
    const reading = await findLatestRateLimits(p);
    expect(reading).not.toBeNull();
    if (reading && reading.primary.kind === 'ratio') {
      expect(reading.primary.ratio).toBeCloseTo(0.585);
    } else {
      throw new Error('primary 应为 ratio');
    }
  });
});

describe('大文件尾部读取', () => {
  it('rate_limits 在文件开头且文件超过尾部窗口 → 全量兜底命中', async () => {
    const p = makePaths();
    // > 512KB 的普通行 + rate_limits 在首行
    const filler = { timestamp: '2026-11-04T01:00:00.000Z', type: 'response_item', payload: { type: 'message', content: 'x'.repeat(120_000) } };
    p.write('rollout-big.jsonl', [tokenCountLine({ rateLimits: NORMAL_LIMITS }), ...Array.from({ length: 5 }, () => filler)]);
    const reading = await findLatestRateLimits(p);
    expect(reading).not.toBeNull();
    expect(reading?.primary.kind).toBe('ratio');
  });

  it('rate_limits 在超大文件尾部 → 尾部块直接命中', async () => {
    const p = makePaths();
    const filler = { timestamp: '2026-11-04T01:00:00.000Z', type: 'response_item', payload: { type: 'message', content: 'x'.repeat(120_000) } };
    p.write('rollout-tail.jsonl', [...Array.from({ length: 5 }, () => filler), tokenCountLine({ rateLimits: NORMAL_LIMITS })]);
    const reading = await findLatestRateLimits(p);
    expect(reading).not.toBeNull();
  });
});

// ── app-server 实时通道 ───────────────────────────────────────────────────

// codex-cli 0.164.0 account/rateLimits/read 实测响应结构（删去无关字段）
const APP_SERVER_RESULT = {
  ordinaryUsageAllowed: true,
  rateLimits: {
    limitId: 'codex',
    primary: { usedPercent: 12.5, windowDurationMins: 300, resetsAt: 1_793_900_000 },
    secondary: { usedPercent: 53, windowDurationMins: 10_080, resetsAt: 1_794_400_000 },
    planType: 'plus',
  },
  rateLimitResetCredits: {
    availableCount: 2,
    credits: [
      { status: 'available', resetType: 'codexRateLimits', expiresAt: 1_794_600_000, title: 'Full reset' },
      { status: 'available', resetType: 'codexRateLimits', expiresAt: 1_794_500_000, title: 'Full reset' },
      { status: 'used', resetType: 'codexRateLimits', expiresAt: 1_794_700_000, title: 'Full reset' },
    ],
  },
};

describe('parseAppServerRateLimits', () => {
  it('双窗口 + 重置权益按契约映射；fetchedAt 取拉取时刻', () => {
    const now = Date.parse('2026-11-05T12:00:00.000Z');
    const reading = parseAppServerRateLimits(APP_SERVER_RESULT, now);
    if (!reading) throw new Error('应解析成功');

    const pri = reading.primary;
    if (pri.kind !== 'ratio') throw new Error('primary 应为 ratio');
    expect(pri.ratio).toBeCloseTo(0.875); // 已用 12.5% → 剩余 87.5%
    expect(pri.window.kind).toBe('fiveHour');
    expect(pri.window.durationMs).toBe(18_000_000);
    expect(pri.resetsAt).toBe(new Date(1_793_900_000 * 1000).toISOString());

    const sec = reading.secondary;
    if (!sec || sec.kind !== 'ratio') throw new Error('secondary 应为 ratio');
    expect(sec.ratio).toBeCloseTo(0.47);
    expect(sec.window.kind).toBe('weekly');

    // 重置权益：count=2、可用、expiresAt 取可用权益中最早过期（非 used 那条）
    expect(reading.reset).toEqual({
      count: 2,
      usable: true,
      expiresAt: new Date(1_794_500_000 * 1000).toISOString(),
    });
    expect(reading.fetchedAt).toBe(new Date(now).toISOString());
  });

  it('primary 缺 usedPercent → null', () => {
    expect(parseAppServerRateLimits({
      rateLimits: { primary: { windowDurationMins: 300, resetsAt: 1 } },
    })).toBeNull();
  });

  it('rateLimitResetCredits 缺失 → reset 为 null，窗口照常', () => {
    const reading = parseAppServerRateLimits({
      rateLimits: APP_SERVER_RESULT.rateLimits,
    });
    if (!reading) throw new Error('应解析成功');
    expect(reading.reset).toBeNull();
  });

  it('availableCount 为 0 → usable false', () => {
    const reading = parseAppServerRateLimits({
      rateLimits: APP_SERVER_RESULT.rateLimits,
      rateLimitResetCredits: { availableCount: 0, credits: [] },
    });
    if (!reading) throw new Error('应解析成功');
    expect(reading.reset).toEqual({ count: 0, usable: false, expiresAt: null });
  });
});

describe('read 双通道', () => {
  it('app-server 实时成功 → 优先返回，reset 与 fetchedAt 来自实时通道', async () => {
    const p = makePaths();
    writeFileSync(p.authFile, '{}');
    p.write('rollout-old.jsonl', [tokenCountLine({ rateLimits: NORMAL_LIMITS })]);

    const realtime: RateLimitsReading = {
      ...parseAppServerRateLimits(APP_SERVER_RESULT, Date.parse('2026-11-05T12:00:00.000Z'))!,
      reset: { count: 2, usable: true, expiresAt: '2026-11-08T00:00:00.000Z' },
    };
    const snap = await createCodexProvider(p, { readRealtime: async () => realtime }).read(new AbortController().signal);

    expect(snap.health).toBe('ok');
    expect(snap.fetchedAt).toBe('2026-11-05T12:00:00.000Z'); // 实时时刻，非 rollout 的 11-04
    expect(snap.reset).toEqual({ count: 2, usable: true, expiresAt: '2026-11-08T00:00:00.000Z' });
  });

  it('app-server 返回 null → 回退 rollout 快照', async () => {
    const p = makePaths();
    writeFileSync(p.authFile, '{}');
    p.write('rollout-a.jsonl', [tokenCountLine({ rateLimits: NORMAL_LIMITS })]);

    const snap = await createCodexProvider(p, { readRealtime: async () => null }).read(new AbortController().signal);
    expect(snap.health).toBe('ok');
    expect(snap.fetchedAt).toBe('2026-11-04T02:00:00.000Z'); // rollout 数据行时间戳
    expect(snap.reset).toBeNull();
  });

  it('app-server 抛错 → 吞掉并回退 rollout，不拖垮读取', async () => {
    const p = makePaths();
    writeFileSync(p.authFile, '{}');
    p.write('rollout-a.jsonl', [tokenCountLine({ rateLimits: NORMAL_LIMITS })]);

    const snap = await createCodexProvider(p, {
      readRealtime: async () => {
        throw new Error('boom');
      },
    }).read(new AbortController().signal);
    expect(snap.health).toBe('ok');
    expect(snap.fetchedAt).toBe('2026-11-04T02:00:00.000Z');
  });

  it('app-server 与 rollout 均无数据 → no-data', async () => {
    const p = makePaths();
    writeFileSync(p.authFile, '{}');
    const snap = await createCodexProvider(p, { readRealtime: async () => null }).read(new AbortController().signal);
    expect(snap.health).toBe('no-data');
  });

  it.each(['stdin', 'stdout'] as const)('app-server 的 %s 管道报错后回退到 rollout', async (pipe) => {
    const p = makePaths();
    writeFileSync(p.authFile, '{}');
    p.write('rollout-a.jsonl', [tokenCountLine({ rateLimits: NORMAL_LIMITS })]);
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() });
    vi.mocked(spawn).mockReturnValueOnce(child as unknown as ReturnType<typeof spawn>);
    const controller = new AbortController();
    try {
      const reading = createCodexProvider(p).read(controller.signal);
      child[pipe].emit('error', new Error('pipe closed'));
      expect(await reading).toMatchObject({ health: 'ok', fetchedAt: '2026-11-04T02:00:00.000Z' });
    } finally {
      controller.abort();
      vi.mocked(spawn).mockReset();
    }
  });

  it('taskkill 启动失败的 error 事件被接住，不产生未捕获异常', async () => {
    // codex 子进程立刻退出 → finish → killTree → taskkill 启动即报错
    const child = Object.assign(new EventEmitter(), { pid: 4242, kill: vi.fn(),
      stdout: new EventEmitter(), stdin: new PassThrough() });
    const killer = new EventEmitter();
    vi.mocked(spawn)
      .mockImplementationOnce((): ReturnType<typeof spawn> => {
        process.nextTick(() => child.emit('exit', 1));
        return child as unknown as ReturnType<typeof spawn>;
      })
      .mockImplementationOnce((): ReturnType<typeof spawn> => {
        process.nextTick(() => killer.emit('error', new Error('spawn taskkill ENOENT')));
        return killer as unknown as ReturnType<typeof spawn>;
      });
    try {
      expect(await readViaAppServer(new AbortController().signal)).toBeNull();
      // win32 下第二次 spawn 即 taskkill：确保用例确实走到了这条路径
      expect(vi.mocked(spawn)).toHaveBeenCalledTimes(process.platform === 'win32' ? 2 : 1);
      expect(child.kill).toHaveBeenCalledTimes(1);
    } finally {
      vi.mocked(spawn).mockReset();
    }
  });
});
