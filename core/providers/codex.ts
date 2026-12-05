// codex provider（M4-2，依据 docs/providers/capability.md）：
// 主通道 `codex app-server` 实时读取（官方 stdio JSON-RPC，认证由 CLI 自管），
// rollout jsonl 快照降级为兜底（app-server 不可用/超时/协议失败时）。
// - app-server：initialize → account/rateLimits/read，实时拿 5h/周双窗口
//   + rateLimitResetCredits（重置权益，ResetEligibility 的真实数据源）；
//   fetchedAt = 本次拉取时间（数据是此刻实时取回的）
// - rollout 兜底：rate_limits 随 token_count 事件落盘，取「最新文件中最后一条」；
//   fetchedAt 用数据行自身时间戳（rollout 只在使用 Codex 时刷新，不伪造「现在」）；
//   此路径无重置权益数据，reset 置 null
// - burn（token 三口径）需要跨会话聚合，与 Claude 侧共享 jsonl 统计器，后续任务
import { spawn, type ChildProcess } from 'node:child_process';
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import type {
  AgentSnapshot,
  Metric,
  ProbeResult,
  ResetEligibility,
  UsageProvider,
  WindowKind,
} from '../types.js';
import { scrubDashboardEnv } from '../config.js';
import { createPlaceholderSnapshot } from '../snapshot.js';

/** rate_limits 里一个窗口的形状（rollout jsonl 实测结构，capability.md v0.2） */
interface RateLimitWindow {
  used_percent?: unknown;
  window_minutes?: unknown;
  resets_at?: unknown;
}

interface RateLimits {
  primary?: RateLimitWindow;
  secondary?: RateLimitWindow;
}

interface RolloutLine {
  timestamp?: unknown;
  payload?: { rate_limits?: RateLimits };
}

export interface CodexProviderPaths {
  /** ~/.codex/sessions 根目录 */
  sessionsDir: string;
  /** ~/.codex/auth.json；存在视为已登录（不解析内容） */
  authFile: string;
}

export function defaultCodexPaths(env: NodeJS.ProcessEnv = process.env): CodexProviderPaths {
  // 与 core/token-meter/index.ts 对齐：优先读取 CODEX_HOME
  const root = env['CODEX_HOME']?.trim() ? resolve(env['CODEX_HOME'].trim()) : join(homedir(), '.codex');
  return { sessionsDir: join(root, 'sessions'), authFile: join(root, 'auth.json') };
}

/** 按窗口分钟数映射契约 WindowKind；非 5h/周 的窗口如实标 custom */
function windowKindOf(minutes: number): WindowKind {
  if (minutes === 300) return 'fiveHour';
  if (minutes === 10_080) return 'weekly';
  return 'custom';
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/** 单窗口 → RatioMetric；缺任一必要字段返回 null（不估算） */
function windowToMetric(
  win: RateLimitWindow | undefined,
  fallbackKind: WindowKind,
): Metric | null {
  if (!win || !isFiniteNumber(win.used_percent)) return null;
  const durationMs = isFiniteNumber(win.window_minutes) ? win.window_minutes * 60_000 : null;
  const resetsMs = isFiniteNumber(win.resets_at) ? win.resets_at * 1000 : null;
  return {
    kind: 'ratio',
    // 契约 ratio = 剩余比例（表盘「5H 剩余」、tone 阈值均按剩余判定）；源数据是已用百分比
    ratio: Math.min(1, Math.max(0, 1 - win.used_percent / 100)),
    remaining: null,
    limit: null,
    unit: 'pct',
    resetsAt: resetsMs === null ? null : new Date(resetsMs).toISOString(),
    // startsAt 无显式字段：有 durationMs 与 resetsAt 时倒推，缺任一则 null（时间弧不画）
    window: {
      kind: durationMs !== null ? windowKindOf(durationMs / 60_000) : fallbackKind,
      durationMs,
      startsAt: resetsMs !== null && durationMs !== null
        ? new Date(resetsMs - durationMs).toISOString()
        : null,
    },
  };
}

export interface RateLimitsReading {
  primary: Metric;
  secondary: Metric | null;
  /** 重置权益；rollout 路径无此数据，置 null */
  reset: ResetEligibility | null;
  /** 数据自身时间戳（rollout 为数据行时间戳，app-server 为本次拉取时间） */
  fetchedAt: string;
}

const TAIL_BYTES = 512 * 1024;
const MAX_FILES = 8;

/** 列出 sessions 下按 mtime 倒序的 rollout 文件（子目录按日期分层） */
function listRolloutFiles(sessionsDir: string): string[] {
  const out: Array<{ file: string; mtime: number }> = [];
  const walk = (dir: string, depth: number): void => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      const p = join(dir, name);
      let st: ReturnType<typeof statSync>;
      try {
        st = statSync(p);
      } catch {
        continue; // 文件刚好消失
      }
      if (st.isDirectory()) {
        if (depth > 0) walk(p, depth - 1);
      } else if (st.isFile() && name.startsWith('rollout-') && name.endsWith('.jsonl')) {
        out.push({ file: p, mtime: st.mtimeMs });
      }
    }
  };
  // 目录结构 sessions/yyyy/mm/dd/*.jsonl 共 3 层；给 4 层余量
  walk(sessionsDir, 4);
  return out.sort((a, b) => b.mtime - a.mtime).map((e) => e.file);
}

/** 从一行 jsonl 提取 rate_limits 快照；行与结构不合法返回 null */
function parseRateLimitsLine(raw: string): RateLimitsReading | null {
  let obj: RolloutLine;
  try {
    obj = JSON.parse(raw) as RolloutLine;
  } catch {
    return null;
  }
  const limits = obj.payload?.rate_limits;
  if (!limits) return null;
  const primary = windowToMetric(limits.primary, 'fiveHour');
  if (primary === null) return null;
  return {
    primary,
    secondary: windowToMetric(limits.secondary, 'weekly'),
    reset: null,
    fetchedAt: typeof obj.timestamp === 'string' ? obj.timestamp : '',
  };
}

async function readLinesFromEnd(
  file: string,
  onLine: (raw: string) => boolean,
): Promise<void> {
  // 尾部 512KB 足够覆盖最后若干 token_count 行；JSON 行边界靠丢弃首段残行保证
  const { size } = statSync(file);
  if (size === 0) return;
  const start = Math.max(0, size - TAIL_BYTES);
  const stream: Readable = createReadStream(file, { start, encoding: 'utf8' });
  let buffer = '';
  let firstChunk = start > 0;
  for await (const chunk of stream) {
    buffer += chunk as string;
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (firstChunk) {
        firstChunk = false; // 起点切出的残行，丢弃
        continue;
      }
      if (onLine(line)) return;
    }
  }
  if (buffer && !firstChunk) onLine(buffer);
}

async function readFileFull(file: string, onLine: (raw: string) => boolean): Promise<void> {
  const stream = createReadStream(file, { encoding: 'utf8' });
  let buffer = '';
  for await (const chunk of stream) {
    buffer += chunk as string;
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (onLine(line)) return;
    }
  }
  if (buffer) onLine(buffer);
}

/**
 * 扫描 sessions 目录取最新 rate_limits 快照。
 * 按文件 mtime 倒序尝试最近 MAX_FILES 个文件：尾部块反向找最后一条合法行，
 * 尾部没有（极端长行）再全文件流式读。都没有返回 null。
 */
export async function findLatestRateLimits(
  paths: CodexProviderPaths,
): Promise<RateLimitsReading | null> {
  const files = listRolloutFiles(paths.sessionsDir);
  let fallbackFile: string | null = null;
  for (const file of files.slice(0, MAX_FILES)) {
    // 容器对象规避 TS 对回调赋值的控制流收窄
    const found: { value: RateLimitsReading | null } = { value: null };
    await readLinesFromEnd(file, (line) => {
      const parsed = parseRateLimitsLine(line);
      if (parsed) found.value = parsed;
      return false; // 继续收集，取「最后一条」
    });
    if (found.value) {
      return withFallbackTime(found.value, file);
    }
    fallbackFile ??= file;
  }
  // 尾部块都没命中：对最近一个文件做全量兜底
  if (fallbackFile) {
    const found: { value: RateLimitsReading | null } = { value: null };
    await readFileFull(fallbackFile, (line) => {
      const parsed = parseRateLimitsLine(line);
      if (parsed) found.value = parsed;
      return false;
    });
    if (found.value) return withFallbackTime(found.value, fallbackFile);
  }
  return null;
}

/** 行时间戳缺失时回退文件 mtime，表达真实数据年龄 */
function withFallbackTime(reading: RateLimitsReading, file: string): RateLimitsReading {
  return reading.fetchedAt
    ? reading
    : { ...reading, fetchedAt: new Date(statSync(file).mtimeMs).toISOString() };
}

// ── app-server 实时通道（capability.md：官方 stdio JSON-RPC，认证由 CLI 自管）──

/** account/rateLimits/read 响应中一个窗口的形状（codex-cli 0.164.0 实测，camelCase） */
interface AppServerWindow {
  usedPercent?: unknown;
  windowDurationMins?: unknown;
  resetsAt?: unknown;
}

interface AppServerResult {
  rateLimits?: { primary?: AppServerWindow; secondary?: AppServerWindow };
  rateLimitResetCredits?: { availableCount?: unknown; credits?: unknown };
}

/** app-server 窗口 → rollout 窗口结构，复用同一套 windowToMetric 映射 */
function adaptWindow(win: AppServerWindow | undefined): RateLimitWindow {
  return {
    used_percent: win?.usedPercent,
    window_minutes: win?.windowDurationMins,
    resets_at: win?.resetsAt,
  };
}

/** 重置权益映射：count 取 availableCount，expiresAt 取可用权益中最早过期（保守表达可用窗口） */
function parseResetCredits(result: AppServerResult): ResetEligibility | null {
  const credits = result.rateLimitResetCredits;
  if (!credits || !isFiniteNumber(credits.availableCount)) return null;
  const count = Math.max(0, Math.floor(credits.availableCount));
  let earliest: number | null = null;
  if (Array.isArray(credits.credits)) {
    for (const c of credits.credits) {
      if (typeof c !== 'object' || c === null) continue;
      const { status, expiresAt } = c as { status?: unknown; expiresAt?: unknown };
      if (status !== 'available' || !isFiniteNumber(expiresAt)) continue;
      if (earliest === null || expiresAt < earliest) earliest = expiresAt;
    }
  }
  return {
    count,
    usable: count > 0,
    expiresAt: earliest === null ? null : new Date(earliest * 1000).toISOString(),
  };
}

/** account/rateLimits/read 的 result → RateLimitsReading；结构不合法返回 null */
export function parseAppServerRateLimits(result: unknown, now = Date.now()): RateLimitsReading | null {
  if (typeof result !== 'object' || result === null) return null;
  const r = result as AppServerResult;
  const limits = r.rateLimits;
  if (!limits) return null;
  const primary = windowToMetric(adaptWindow(limits.primary), 'fiveHour');
  if (primary === null) return null;
  return {
    primary,
    secondary: windowToMetric(adaptWindow(limits.secondary), 'weekly'),
    reset: parseResetCredits(r),
    // 实时拉取：fetchedAt 表达数据是此刻取回的
    fetchedAt: new Date(now).toISOString(),
  };
}

const APP_SERVER_TIMEOUT_MS = 8_000;

/** 杀整个进程树：Windows 下 spawn(shell) 的 pid 是 cmd，child.kill 杀不掉 codex 本体 */
function killTree(child: ChildProcess): void {
  if (child.pid === undefined) return;
  if (process.platform === 'win32') {
    // taskkill 缺失（ENOENT）时 error 事件必须有人接，否则会冒泡为未捕获异常；此时退回 child.kill
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
      .on('error', () => {
        try { child.kill(); } catch { /* 进程已退出 */ }
      });
  } else {
    try {
      child.kill('SIGKILL');
    } catch {
      // 进程已退出
    }
  }
}

/** 解析本机 codex 可执行入口：不经由 shell 启动，Windows 优先 .exe 或解析 npm .cmd 指向的 JS 脚本 */
function resolveCodexCommand(env: NodeJS.ProcessEnv): { command: string; args: string[] } | null {
  const pathVar = env['PATH'] ?? env['Path'] ?? '';
  const dirs = pathVar.split(delimiter).filter((dir) => dir && isAbsolute(dir));
  if (process.platform !== 'win32') {
    for (const dir of dirs) {
      const bin = join(dir, 'codex');
      if (existsSync(bin)) return { command: bin, args: ['app-server'] };
    }
    return { command: 'codex', args: ['app-server'] };
  }
  for (const dir of dirs) {
    const exe = join(dir, 'codex.exe');
    if (existsSync(exe)) return { command: exe, args: ['app-server'] };
    const cmd = join(dir, 'codex.cmd');
    if (!existsSync(cmd)) continue;
    try {
      const content = readFileSync(cmd, 'utf8');
      const match = content.match(/%dp0%\\([^"\r\n]+?\.(?:m?js|cjs))/i);
      const script = match ? resolve(dir, match[1]!) : join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
      if (existsSync(script)) return { command: process.execPath, args: [script, 'app-server'] };
    } catch { /* 继续查找下一个 PATH 目录 */ }
  }
  return null;
}

/**
 * spawn `codex app-server`，行分隔 JSON-RPC：initialize → account/rateLimits/read。
 * spawn 失败/超时/被中断/协议错误一律返回 null，由调用方回退 rollout。
 * signal 可缺省：仅失去「外部提前取消」能力，超时兜底仍在。
 */
export function readViaAppServer(signal?: AbortSignal): Promise<unknown> {
  return new Promise((resolvePromise) => {
    const env = scrubDashboardEnv();
    const entry = resolveCodexCommand(env);
    if (!entry) {
      resolvePromise(null);
      return;
    }
    let child: ChildProcess;
    try {
      child = spawn(entry.command, entry.args, { stdio: ['pipe', 'pipe', 'ignore'], env, windowsHide: true });
    } catch {
      resolvePromise(null);
      return;
    }
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const pending = new Map<number, (msg: { result?: unknown; error?: unknown }) => void>();
    let buffer = '';

    const finish = (value: unknown): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      // 让仍在等响应的 call 落空，避免悬挂的 Promise 持有子进程引用
      for (const resolvePending of pending.values()) resolvePending({ error: Object.freeze({}) });
      pending.clear();
      killTree(child);
      resolvePromise(value);
    };
    const onAbort = (): void => finish(null);
    signal?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => finish(null), APP_SERVER_TIMEOUT_MS);
    const onReadFailure = (): void => finish(null);
    child.on('error', onReadFailure);
    child.stdin?.on('error', onReadFailure);
    child.stdout?.on('error', onReadFailure);
    // 进程提前退出（未拿到响应）：finish 已 settle 时是 no-op，未 settle 则立即结束等待
    child.on('exit', () => finish(null));

    child.stdout?.on('data', (d: Buffer) => {
      buffer += d.toString('utf8');
      let idx: number;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;
        let msg: { id?: number; result?: unknown; error?: unknown };
        try {
          msg = JSON.parse(line) as { id?: number; result?: unknown; error?: unknown };
        } catch {
          continue; // 通知或非 JSON 输出
        }
        if (typeof msg.id === 'number' && pending.has(msg.id)) {
          pending.get(msg.id)!(msg);
          pending.delete(msg.id);
        }
      }
    });

    const call = (
      id: number,
      method: string,
      params?: unknown,
    ): Promise<{ result?: unknown; error?: unknown } | null> =>
      new Promise((res) => {
        pending.set(id, res);
        try {
          child.stdin?.write(JSON.stringify(
            params !== undefined ? { jsonrpc: '2.0', id, method, params } : { jsonrpc: '2.0', id, method },
          ) + '\n');
        } catch {
          res(null); // 进程已退出
        }
      });

    void (async () => {
      const init = await call(1, 'initialize', {
        clientInfo: { name: 'agent-dashboard', title: 'AgentDashboard', version: '0.1.1' },
      });
      if (!init || init.error) return finish(null);
      const limits = await call(2, 'account/rateLimits/read');
      finish(limits && !limits.error ? limits.result : null);
    })().catch(() => finish(null));
  });
}

export interface CodexProviderOptions {
  /** app-server 实时读取函数（默认 spawn codex app-server；测试注入用） */
  readRealtime?: (signal: AbortSignal) => Promise<RateLimitsReading | null>;
}

/** 默认实时通道：app-server 拉取 + 结构解析，任何失败返回 null（回退 rollout） */
async function readRealtimeDefault(signal: AbortSignal): Promise<RateLimitsReading | null> {
  const result = await readViaAppServer(signal);
  return parseAppServerRateLimits(result);
}

export function createCodexProvider(
  paths: CodexProviderPaths = defaultCodexPaths(),
  options: CodexProviderOptions = {},
): UsageProvider {
  const readRealtime = options.readRealtime ?? readRealtimeDefault;
  return {
    id: 'codex',
    label: 'Codex',
    async probe(): Promise<ProbeResult> {
      // 只探测存在性，不读取内容（凭据不进内存更不进日志）
      if (existsSync(paths.authFile)) return { ok: true, credentialType: 'oauth' };
      // 区分「空白机未安装 Codex」与「目录存在但未登录」，避免新用户首屏误报需登录
      if (!existsSync(dirname(paths.authFile)) && !existsSync(paths.sessionsDir)) {
        return { ok: false, credentialType: 'none', health: 'no-data', reason: '未检测到本机 Codex 配置目录' };
      }
      return { ok: false, credentialType: 'none', health: 'auth-required', reason: 'auth.json 不存在' };
    },
    async read(signal: AbortSignal): Promise<AgentSnapshot> {
      if (!existsSync(paths.authFile)) {
        const installed = existsSync(dirname(paths.authFile)) || existsSync(paths.sessionsDir);
        return createPlaceholderSnapshot('codex', 'Codex', installed ? 'auth-required' : 'no-data');
      }
      // 主通道：app-server 实时读取（失败不抛错，落回 rollout）
      const realtime = await readRealtime(signal).catch(() => null);
      if (realtime) {
        return {
          id: 'codex',
          name: 'Codex',
          health: 'ok',
          primary: realtime.primary,
          secondary: realtime.secondary,
          burn: null,
          reset: realtime.reset,
          fetchedAt: realtime.fetchedAt,
          source: 'api',
        };
      }
      // 兜底：rollout jsonl 离线快照（只在使用 Codex 时刷新，fetchedAt 表达真实年龄）
      const reading = await findLatestRateLimits(paths);
      if (!reading) return createPlaceholderSnapshot('codex', 'Codex', 'no-data');
      return {
        id: 'codex',
        name: 'Codex',
        health: 'ok',
        primary: reading.primary,
        secondary: reading.secondary,
        burn: null,
        reset: reading.reset,
        fetchedAt: reading.fetchedAt,
        source: 'api',
      };
    },
  };
}
