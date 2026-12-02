import { queryFetch } from './transport.js';
import { createHash } from 'node:crypto';
// claude-code provider（M4-1，依据 docs/providers/capability.md v0.2）：
// Claude Code 会经 ccSwitch 随时切换供应商，额度源按 ~/.claude/settings.json 的
// ANTHROPIC_BASE_URL 自动识别（与 ccSwitch 的 codingPlanProviders 路由一致）：
// - DeepSeek → GET /user/balance（CNY 余额）
// - Kimi For Coding → GET {base}/coding/v1/usages（5h + 月）
// - 智谱 GLM / Z.ai → GET {origin}/api/monitor/usage/quota/limit（5h + 周；
//   无套餐时回落 /api/biz/account/query-customer-account-report 余额）
// token 消耗仍走 ~/.claude/projects/**/*.jsonl 自动统计（LCD 右段），
// 额度不可用时回退 manual / token 计数。
// - assistant 行的 usage 逐行累计（流式分段），按 uuid 去重取末现（normalize.ts）
// - burn 按 core 传入的口径统计；AUTO 跟随接口或 manual 额度窗口，否则用本周。
//   文件按 mtime 升序读，跨文件同 uuid 后写覆盖
// - fetchedAt 取 max(参与文件最新 mtime, manual.updatedAt)：诚实表达数据年龄，
//   新鲜度（stale/expired）由 renderer 按 fetchedAt 推导，此处不伪造「现在」
// - 无额度接口时主表退为 absolute token 计数（BalanceDial 型，不编分母），
//   阈值由 settings.balanceThresholds 在 renderer 侧覆盖
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AgentSnapshot, CounterMetric, Metric, ProbeResult, ProviderReadOptions, UsageProvider } from '../types.js';
import { bucketTokens, startOfDay, startOfWeek, type TokenRecord } from '../normalize.js';
import { defaultPaths } from '../config.js';
import { createPlaceholderSnapshot } from '../snapshot.js';
import { readManualEntries } from './manual.js';
import {
  fetchJson,
  isZhipuAuthRejected,
  isZhipuNoPlan,
  kimiUsagesUrl,
  parseKimiQuota,
  parseZhipuBalance,
  parseZhipuQuota,
  quotaFailureOf,
  zhipuBalanceUrl,
  zhipuQuotaUrl,
  type FetchLike,
  type QuotaFailure,
} from './coding-plan.js';

export type { FetchLike } from './coding-plan.js';

/** assistant 行 message.usage 的 token 字段（M0-4 实测结构，capability.md v0.2） */
interface UsageShape {
  input_tokens?: unknown;
  output_tokens?: unknown;
  cache_creation_input_tokens?: unknown;
  cache_read_input_tokens?: unknown;
}

interface JsonlLine {
  uuid?: unknown;
  timestamp?: unknown;
  message?: { usage?: UsageShape };
}

export interface ClaudeProviderPaths {
  /** ~/.claude/projects 根目录 */
  projectsDir: string;
  /** manual.json 路径（额度来源）；null 表示不合并 manual */
  manualPath: string | null;
  /** ~/.claude/settings.json：读取 DeepSeek 接入配置 */
  settingsPath: string;
}

export function defaultClaudePaths(): ClaudeProviderPaths {
  return {
    projectsDir: join(homedir(), '.claude', 'projects'),
    manualPath: defaultPaths().manual,
    settingsPath: join(homedir(), '.claude', 'settings.json'),
  };
}

/** Claude Code 当前指向的额度供应商（token 只留在进程内，不写日志） */
export type ClaudeQuotaKind = 'deepseek' | 'kimi' | 'zhipu';

export interface ClaudeQuotaSource {
  kind: ClaudeQuotaKind;
  token: string;
  baseUrl: string;
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);

function firstNonEmpty(env: Rec, keys: readonly string[]): string {
  for (const key of keys) {
    const value = env[key];
    if (typeof value === 'string' && value.trim() !== '') return value.trim();
  }
  return '';
}

/** 按 base URL 识别额度接口（与 ccSwitch 的 codingPlanProviders 路由一致） */
export function resolveClaudeQuotaSource(config: unknown): ClaudeQuotaSource | null {
  if (!isRec(config) || !isRec(config['env'])) return null;
  const env = config['env'];
  const token = firstNonEmpty(env, ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY']);
  const baseUrl = typeof env['ANTHROPIC_BASE_URL'] === 'string' ? env['ANTHROPIC_BASE_URL'].trim() : '';
  if (!token || !baseUrl) return null;
  let host: string;
  try {
    host = new URL(baseUrl).hostname;
  } catch {
    return null;
  }
  if (/(^|\.)deepseek\.com$/i.test(host)) return { kind: 'deepseek', token, baseUrl };
  if (/(^|\.)kimi\.(com|ai)$/i.test(host)) return { kind: 'kimi', token, baseUrl };
  if (/(^|\.)bigmodel\.cn$/i.test(host) || /(^|\.)z\.ai$/i.test(host)) {
    return { kind: 'zhipu', token, baseUrl };
  }
  return null;
}

export function readClaudeQuotaSource(settingsPath: string): ClaudeQuotaSource | null {
  try {
    return resolveClaudeQuotaSource(JSON.parse(readFileSync(settingsPath, 'utf8')));
  } catch {
    return null;
  }
}

/** DeepSeek 余额响应 → CNY 余额；不可用或结构不符返回 null */
export function parseDeepSeekBalance(payload: unknown): number | null {
  if (!isRec(payload)) return null;
  const infos = payload['balance_infos'];
  if (!Array.isArray(infos)) return null;
  const info = infos.find((item) => isRec(item) && item['currency'] === 'CNY')
    ?? infos.find(isRec);
  if (!info) return null;
  // is_available 只表示余额够不够调用，不代表 Key 失效：零余额也要如实显示
  const raw = info['total_balance'];
  if (typeof raw === 'string' && raw.trim() === '') return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

/** 查询 DeepSeek 账户余额（GET /user/balance）；失败返回 null，不抛错 */
export async function fetchDeepSeekBalance(
  source: Pick<ClaudeQuotaSource, 'token' | 'baseUrl'>,
  signal?: AbortSignal,
  fetchImpl: FetchLike = queryFetch,
): Promise<number | null> {
  try {
    const url = new URL('/user/balance', source.baseUrl).toString();
    const res = await fetchImpl(url, {
      headers: { Authorization: `Bearer ${source.token}` },
      ...(signal ? { signal } : {}),
    });
    if (!res.ok) return null;
    return parseDeepSeekBalance(await res.json());
  } catch {
    return null;
  }
}

/** 余额型主表（DeepSeek/智谱按量账户；契约 unit 暂用 usd，见 docs/02 §3） */
function balanceMetric(value: number): Metric {
  return { kind: 'absolute', value, unit: 'cny', threshold: null };
}

export interface ClaudeQuotaReading {
  primary: Metric;
  secondary: Metric | null;
}

/** 额度查询结果：失败时带分类（auth=凭据被拒，unreachable=网络/结构），供降级说明 */
export interface ClaudeQuotaResult {
  reading: ClaudeQuotaReading | null;
  failure: QuotaFailure | null;
}

/** 额度查询结果：失败时带分类（auth=凭据被拒，unreachable=网络/结构），供降级说明 */
export async function fetchClaudeQuota(
  source: ClaudeQuotaSource,
  signal?: AbortSignal,
  fetchImpl: FetchLike = queryFetch,
): Promise<ClaudeQuotaResult> {
  if (source.kind === 'deepseek') {
    try {
      const url = new URL('/user/balance', source.baseUrl).toString();
      const res = await fetchImpl(url, {
        headers: { Authorization: `Bearer ${source.token}` },
        ...(signal ? { signal } : {}),
      });
      if (!res.ok) return { reading: null, failure: quotaFailureOf(res.status) };
      const value = parseDeepSeekBalance(await res.json());
      return value === null
        ? { reading: null, failure: 'unreachable' }
        : { reading: { primary: balanceMetric(value), secondary: null }, failure: null };
    } catch {
      return { reading: null, failure: 'unreachable' };
    }
  }

  if (source.kind === 'kimi') {
    const url = kimiUsagesUrl(source.baseUrl);
    if (!url) return { reading: null, failure: 'unreachable' };
    const result = await fetchJson(
      url,
      { Authorization: `Bearer ${source.token}`, Accept: 'application/json' },
      signal,
      fetchImpl,
    );
    if (!result.ok) return { reading: null, failure: result.reason };
    const meters = parseKimiQuota(result.payload);
    return meters ? { reading: meters, failure: null } : { reading: null, failure: 'unreachable' };
  }

  const quotaUrl = zhipuQuotaUrl(source.baseUrl);
  if (!quotaUrl) return { reading: null, failure: 'unreachable' };
  const quota = await fetchJson(
    quotaUrl,
    { Authorization: source.token, Accept: 'application/json', 'Accept-Language': 'en-US,en' },
    signal,
    fetchImpl,
  );
  if (quota.ok) {
    const meters = parseZhipuQuota(quota.payload);
    if (meters) return { reading: meters, failure: null };
    if (isZhipuAuthRejected(quota.payload)) return { reading: null, failure: 'auth' };
    // 结构不符且不是「无套餐」：如实失败，不回落余额
    if (!isZhipuNoPlan(quota.payload)) return { reading: null, failure: 'unreachable' };
  } else if (quota.reason === 'auth') {
    return { reading: null, failure: 'auth' };
  }

  // 按量账户没有 Coding Plan：ccSwitch 同样回落账户余额
  const balanceUrl = zhipuBalanceUrl(source.baseUrl);
  if (!balanceUrl) return { reading: null, failure: 'unreachable' };
  const balance = await fetchJson(
    balanceUrl,
    { Authorization: source.token, Accept: 'application/json', 'Accept-Language': 'en-US,en' },
    signal,
    fetchImpl,
  );
  if (balance.ok) {
    const value = parseZhipuBalance(balance.payload);
    return value === null
      ? { reading: null, failure: 'unreachable' }
      : { reading: { primary: balanceMetric(value), secondary: null }, failure: null };
  }
  return { reading: null, failure: balance.reason };
}

/** 从一行 jsonl 提取 token 记录；非 assistant 行 / 字段缺失 / 时间非法返回 null */
export function parseTokenLine(raw: string): TokenRecord | null {
  let obj: JsonlLine;
  try {
    obj = JSON.parse(raw) as JsonlLine;
  } catch {
    return null;
  }
  const usage = obj.message?.usage;
  if (typeof obj.uuid !== 'string' || typeof obj.timestamp !== 'string' || !usage) return null;
  // 四口径求和：input + output + cache_creation + cache_read（缓存读写也是真实消耗）
  let tokens = 0;
  let seen = false;
  for (const v of [usage.input_tokens, usage.output_tokens,
    usage.cache_creation_input_tokens, usage.cache_read_input_tokens]) {
    if (typeof v === 'number' && Number.isFinite(v)) {
      tokens += v;
      seen = true;
    }
  }
  if (!seen || Number.isNaN(Date.parse(obj.timestamp))) return null;
  return { id: obj.uuid, at: obj.timestamp, tokens };
}

export interface ClaudeTokenReading {
  /** sinceMs 之后写入的文件里解析出的 token 记录（未去重，交给 bucketTokens） */
  records: TokenRecord[];
  /** 目录下全部 jsonl 数：>0 即通道可用（本周零用量也是真实读数，不是 no-data） */
  totalFiles: number;
  /** 全部文件中最新 mtime（毫秒）；无文件为 null */
  newestMtimeMs: number | null;
}

/** 列出 projects 下全部 jsonl（mtime 升序；目录结构 projects/<项目>/<会话>.jsonl，留 2 层余量） */
function listJsonlFiles(projectsDir: string): Array<{ file: string; mtime: number }> {
  const out: Array<{ file: string; mtime: number }> = [];
  const walk = (dir: string, depth: number): void => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return; // 目录缺失或不可读：视为无数据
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
      } else if (st.isFile() && name.endsWith('.jsonl')) {
        out.push({ file: p, mtime: st.mtimeMs });
      }
    }
  };
  walk(projectsDir, 2);
  return out.sort((a, b) => a.mtime - b.mtime); // 升序：跨文件同 uuid 后写的覆盖先写的
}

async function readFileLines(file: string, onLine: (raw: string) => void): Promise<void> {
  const stream = createReadStream(file, { encoding: 'utf8' });
  let buffer = '';
  for await (const chunk of stream) {
    buffer += chunk as string;
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) onLine(line);
  }
  if (buffer) onLine(buffer);
}

/**
 * 扫描 projects 目录：只读 mtime ≥ sinceMs 的文件（其内记录必然早于本周起点的
 * 文件对本周/窗口口径无贡献），返回原始记录与目录可用性。
 */
export async function scanClaudeTokens(projectsDir: string, sinceMs: number): Promise<ClaudeTokenReading> {
  const files = listJsonlFiles(projectsDir);
  const reading: ClaudeTokenReading = {
    records: [],
    totalFiles: files.length,
    newestMtimeMs: files.length > 0 ? files[files.length - 1]!.mtime : null,
  };
  for (const { file, mtime } of files) {
    if (mtime < sinceMs) continue;
    await readFileLines(file, (line) => {
      const rec = parseTokenLine(line);
      if (rec) reading.records.push(rec);
    });
  }
  return reading;
}

export function createClaudeProvider(
  paths: ClaudeProviderPaths = defaultClaudePaths(),
  now: () => number = Date.now,
  fetchImpl: FetchLike = queryFetch,
): UsageProvider {
  return {
    id: 'claude-code',
    get cacheScope() { return createHash('sha256').update(JSON.stringify(readClaudeQuotaSource(paths.settingsPath))).digest('hex'); },
    label: 'Claude Code',
    async probe(): Promise<ProbeResult> {
      // 识别到额度供应商时可自动读取；否则仅本地 token 日志通道，额度走 manual
      if (readClaudeQuotaSource(paths.settingsPath)) return { ok: true, credentialType: 'apikey' };
      if (existsSync(paths.projectsDir)) return { ok: true, credentialType: 'none' };
      return { ok: false, credentialType: 'none', health: 'no-data', reason: '~/.claude/projects 不存在' };
    },
    async read(signal?: AbortSignal, options: ProviderReadOptions = {}): Promise<AgentSnapshot> {
      // manual 结构错误时 readManualEntries 返回空表（aggregate 侧会另行上报错误），此处按无额度合并
      const entry = readManualEntries(paths.manualPath).entries.get('claude-code') ?? null;

      const at = now();
      const source = readClaudeQuotaSource(paths.settingsPath);
      const quotaResult = source ? await fetchClaudeQuota(source, signal, fetchImpl) : null;
      const quota = quotaResult?.reading ?? null;
      const primary = quota?.primary ?? entry?.primary;
      let windowStartMs: number | null = null;
      if (primary?.kind === 'ratio' && primary.window.startsAt) {
        const ms = Date.parse(primary.window.startsAt);
        if (!Number.isNaN(ms)) windowStartMs = ms;
      }
      // 智谱 5h 是滚动消耗恢复窗口：resetsAt-5h 只是「最早未恢复消耗」的近似起点
      // （docs/05 §5.4），AUTO 口径按此对齐本地统计，不代表精确用量区间
      const requestedPeriod = options.tokenCounterPeriod ?? 'auto';
      const period = requestedPeriod === 'auto'
        ? windowStartMs !== null ? 'window' : 'week'
        : requestedPeriod;
      const sinceMs = period === 'window' ? windowStartMs
        : period === 'day' ? startOfDay(at) : startOfWeek(at);
      const reading = await scanClaudeTokens(paths.projectsDir, sinceMs ?? startOfWeek(at));
      const bucket = reading.totalFiles > 0 ? bucketTokens(reading.records, sinceMs) : null;
      const burn: CounterMetric | null = bucket === null ? null : {
        kind: 'counter', value: bucket.value, unit: 'token', period, periodStart: bucket.periodStart,
      };

      if (quota !== null) {
        return {
          id: 'claude-code',
          name: 'Claude Code',
          health: 'ok',
          primary: quota.primary,
          secondary: quota.secondary,
          burn,
          reset: entry?.reset ?? null,
          fetchedAt: new Date(at).toISOString(),
          source: 'api',
        };
      }

      // 额度接口失败的分类说明：auth（凭据被拒）与 unreachable（网络/响应）分开表达，
      // 让降级快照仍可告知用户额度读数为何缺失（M4-4 凭据失效可见）
      const degraded = quotaResult?.failure
        ? quotaResult.failure === 'auth'
          ? '额度接口拒绝访问（凭据可能已失效），已回退本地数据'
          : '额度接口不可达或响应异常，已回退本地数据'
        : null;

      if (reading.totalFiles === 0 || (!entry && burn === null)) {
        return {
          ...createPlaceholderSnapshot('claude-code', 'Claude Code', 'no-data', new Date(at).toISOString()),
          ...(degraded ? { degraded } : {}),
        };
      }

      // fetchedAt = 数据年龄（文件 mtime 与 manual 录入时间取新），不取「现在」
      const entryAtMs = entry ? Date.parse(entry.updatedAt) : Number.NaN;
      const dataMs = Math.max(
        reading.newestMtimeMs ?? 0,
        Number.isNaN(entryAtMs) ? 0 : entryAtMs,
      );

      return {
        id: 'claude-code',
        name: 'Claude Code',
        health: 'ok',
        // 无 DeepSeek 余额时的降级：manual 额度，或没有分母的 token 计数
        primary: entry
          ? entry.primary
          : { kind: 'absolute', value: burn?.value ?? 0, unit: 'token', threshold: null },
        secondary: entry?.secondary ?? null,
        burn,
        reset: entry?.reset ?? null,
        fetchedAt: new Date(dataMs).toISOString(),
        // 主指标来自 manual.json 时来源如实标 manual（renderer 据此收紧新鲜度阈值）
        source: entry ? 'manual' : 'api',
        ...(degraded ? { degraded } : {}),
      };
    },
  };
}
