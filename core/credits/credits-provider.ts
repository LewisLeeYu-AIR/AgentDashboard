import { hasWorkbuddyCredentials, readWorkbuddyDirect } from './workbuddy-direct.js';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
// - 主通道：用户自定义 MCP 服务的 tools/call，返回「已用积分 + 可选总积分」
// - 只读 MCP：不绑定工具时列出服务与工具，帮助用户在设置页挑选，不发任何写操作
// - 本机兜底：读取本机会话日志中已记录的积分消耗；没有总积分时只报已用，
//   不推断上限、不报剩余（CONTEXT.md：缺失不得显示为零额度）
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AbsoluteMetric, AgentSnapshot, ProbeResult, UsageProvider } from '../types.js';
import { createPlaceholderSnapshot } from '../snapshot.js';
import { isWorkbuddyDailyReward } from '../guards.js';
import { openMcpSession, type McpSession, type ToolDef } from './mcp-client.js';
import { rollBaseline, usedSinceBaseline, type BaselineStore } from './baseline.js';
import { periodWindow } from './period.js';
import type { CreditAgentId, CreditBinding, CreditsConfig, CreditUsageReading, McpServerConfig, WorkbuddyDailyReward } from './types.js';
import { CREDIT_AGENT_LABELS } from './types.js';

export type { CreditAgentId } from './types.js';

export interface CreditsSources {
  /** 每次 probe/read 重新求值：设置保存后无需重启 core */
  servers(): Record<string, McpServerConfig>;
  config(): CreditsConfig;
}

export interface CreditPaths {
  workbuddyDb: string;
}

export function defaultCreditPaths(): CreditPaths {
  return {
    workbuddyDb: join(homedir(), '.workbuddy', 'workbuddy.db'),
  };
}

/** 读取 MCP 工具结果并归一为积分读数；字段名做宽松匹配，数值必须有限且非负 */
export interface ParsedCredits {
  used: number;
  inferredUsed?: true;
  creditCounter?: string;
  dailyReward?: WorkbuddyDailyReward;
  total: number | null;
  remaining?: number;
  label: string | null;
  /** 服务显式给出的本周期起点（ISO），优先于本机推算 */
  since: string | null;
  /** 服务说明周期已重置（只用于展示） */
  cycleReset: string | null;
}

export function parseCreditPayload(value: unknown): ParsedCredits | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0
      ? { used: value, total: null, label: null, since: null, cycleReset: null } : null;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const levels = flattenLevels(value as Record<string, unknown>);
  // 顶层没有积分字段（只包了一层 data/result）时，以那个包装对象为主视图
  const RECOGNIZED = new Set(['used', 'usedcredits', 'creditsused', 'credits_used', 'consumed', 'usage',
    'usedpoints', 'used_points', 'spent', 'total', 'totalcredits', 'creditstotal', 'limit', 'creditlimit',
    'creditslimit', 'quota', 'creditquota', 'total_points', 'totalpoints', 'monthly_limit', 'max',
    'remaining', 'left', 'balance', 'credits', 'available', 'remainingcredits', 'remaining_points', 'surplus']);
  const rec = levels.slice(1).find((level) =>
    Object.keys(level).some((k) => RECOGNIZED.has(k.toLowerCase()))) ?? levels[0];
  const pick = (keys: string[]): number | null => {
    for (const key of keys) {
      for (const level of levels) {
        const raw = level[key];
        const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
        if (Number.isFinite(n) && n >= 0) return n;
      }
    }
    return null;
  };
  const total = pick(['total', 'totalCredits', 'creditsTotal', 'limit', 'creditLimit', 'creditsLimit',
    'credit_limit', 'credit_quota', 'credits_limit', 'quota', 'creditQuota', 'total_points', 'totalPoints',
    'monthly_limit', 'max']);
  // 优先「已用」，其次「剩余 + 总量」，最后只拿到剩余时不反推已用
  const used = pick(['used', 'usedCredits', 'creditsUsed', 'credits_used', 'consumed', 'usage',
    'usedPoints', 'used_points', 'spent']);
  const remaining = pick(['remaining', 'left', 'balance', 'credits', 'available', 'remainingCredits',
    'remaining_points', 'surplus']);
  const dailyReward = levels.map((level) => level.dailyReward).find(isWorkbuddyDailyReward);
  if (used !== null) return { used, total, ...(remaining !== null ? { remaining } : {}),
    ...(dailyReward ? { dailyReward } : {}),
    ...(typeof rec.creditCounter === 'string' ? { creditCounter: rec.creditCounter } : {}),
    ...(rec.inferredUsed === true ? { inferredUsed: true } : {}),
    label: pickLabel(rec), since: pickSince(levels), cycleReset: pickReset(levels) };
  if (remaining !== null && total !== null && total >= remaining) {
    return { used: total - remaining, inferredUsed: true, total, label: pickLabel(rec), since: pickSince(levels), cycleReset: pickReset(levels) };
  }
  return null;
}

/** 两层视图：[顶层, 顶层各嵌套对象]；兼容 { data: { credits: … } } 这类包装 */
function flattenLevels(rec: Record<string, unknown>): Array<Record<string, unknown>> {
  const nested = Object.values(rec).filter((v): v is Record<string, unknown> =>
    typeof v === 'object' && v !== null && !Array.isArray(v));
  return [rec, ...nested];
}

function pickSince(levels: Array<Record<string, unknown>>): string | null {
  for (const level of levels) {
    for (const key of ['periodStart', 'period_start', 'since', 'cycleStart', 'cycle_start']) {
      const raw = level[key];
      if (typeof raw !== 'string') continue;
      const ms = Date.parse(raw);
      if (!Number.isNaN(ms)) return new Date(ms).toISOString();
    }
  }
  return null;
}

function pickReset(levels: Array<Record<string, unknown>>): string | null {
  for (const level of levels) {
    const flag = level['reset'] ?? level['cycleReset'] ?? level['cycle_reset'];
    if (flag === true) return '服务已标记周期重置';
    if (typeof flag === 'string' && flag.trim()) return `服务周期：${flag.trim().slice(0, 40)}`;
  }
  return null;
}

function pickLabel(rec: Record<string, unknown>): string | null {
  for (const key of ['plan', 'planName', 'subscription', 'resetAt', 'resetTime', 'expiresAt']) {
    const v = rec[key];
    if (typeof v === 'string' && v.trim()) return v.trim().slice(0, 60);
  }
  return null;
}

/** 未显式指定工具时的候选顺序：优先额度/积分语义，避免误调累计型工具 */
const TOOL_HINTS = ['credit', 'quota', 'balance', 'usage', 'point'];

export function pickTool(tools: readonly ToolDef[], hint: string): ToolDef | null {
  const candidates = tools.filter((tool) => TOOL_HINTS.some((h) => tool.name.toLowerCase().includes(h)));
  if (candidates.length === 0) return tools.length === 1 ? tools[0] : null;
  const exact = candidates.filter((tool) => tool.name.toLowerCase().includes(hint));
  return (exact.length > 0 ? exact : candidates)[0];
}

/** 输出给设置页的只读 MCP 探测结果（不含任何入参值） */
export interface McpProbeReport {
  server: string;
  label: string;
  health: 'ok' | 'unreachable';
  tools: Array<{ name: string; description?: string }>;
  note?: string;
}

export interface CreditsProviderOptions {
  /** 注入给 MCP 服务的目标参数：{ tool: name, agent: id } */
  injectToolArgs?: boolean;
  now?: () => number;
  /** 本机日志基线；缺省时不做跨重启扣减（只能得到累计值） */
  baselines?: BaselineStore;
}

/** 积分读数统一成「累计消耗 + 坐标」，无论来自 MCP 还是本机日志 */
interface CumulativeReading {
  cumulative: number;
  /** 该累计值自何时开始计；null 表示口径不明（只能以读取时刻为基线） */
  since: string | null;
  total: number | null;
  note: string;
  creditUsage?: CreditUsageReading;
  dailyReward?: AgentSnapshot['workbuddyDailyReward'];
}

const fingerprint = (...values: unknown[]) => createHash('sha256').update(JSON.stringify(values)).digest('hex');

function creditUsage(used: number, source: CreditUsageReading['source'], scope: string, ...counterParts: unknown[]) {
  return Number.isFinite(used) && used >= 0 ? { used, source, scope, counter: fingerprint(...counterParts) } : undefined;
}

export function createCreditsProvider(
  id: CreditAgentId,
  sources: CreditsSources,
  options: CreditsProviderOptions = {},
  paths: CreditPaths = defaultCreditPaths(),
): UsageProvider {
  const now = options.now ?? Date.now;
  const label = CREDIT_AGENT_LABELS[id];
  const placeholder = (health: 'no-data' | 'unreachable' | 'auth-required', note?: string): AgentSnapshot => ({
    ...createPlaceholderSnapshot(id, label, health, new Date(now()).toISOString()),
    primary: absoluteMetric(null, null),
    ...(note ? { degraded: note } : {}),
  });
  const binding = (): CreditBinding | null => sources.config()[id] ?? null;
  const serverFor = (b: CreditBinding): McpServerConfig | null => sources.servers()[b.server] ?? null;
  const cacheScope = () => fingerprint(binding(), sources.servers(), process.env.WORKBUDDY_COOKIE, process.env.WORKBUDDY_TOKEN);

  /**
   * 累计读数 → 本期读数。
   * 只有设了周期阈值才扣基线：没有周期时「累计」就是唯一可信口径，
   * 强行扣一个任意起点反而会造出一个无人认可的「本期」。
   */
  const compose = (reading: CumulativeReading): AgentSnapshot => {
    const at = now();
    const window = thresholdWindow(id, sources.config(), at);
    const store = options.baselines;
    let used = reading.cumulative;
    let note = reading.note;
    // 服务会按周期自行统计时（给出 periodStart），读数已就是本期已用，不再扣基线
    if (store && window && !reading.since) {
      const next = rollBaseline(store.get(id), reading.cumulative, window, at);
      if (next && next !== store.get(id)) store.set(id, next);
      const baseline = next ?? store.get(id);
      if (baseline) {
        used = usedSinceBaseline(baseline, reading.cumulative);
        if (window) {
        const origin = reading.since ?? baseline.at;
        note = `${note} · 本期已用 ${used.toFixed(2)}（累计 ${reading.cumulative.toFixed(2)} 扣除基线 `
          + `${baseline.value.toFixed(2)}，${baseline.kind === 'install' ? '基线收于本机记录' : '按周期滚动'}，`
          + `周期起点 ${dayTime(window?.from ?? origin)}）`;
        }
      }
    }
    // 阈值：周期阈值（作者主动设定）优先于数据源自报的总量
    const threshold = sources.config().creditThresholds?.[id]?.value ?? reading.total;
    return {
      id, name: label, health: 'ok', source: 'api',
      primary: absoluteMetric(used, threshold),
      secondary: null, burn: null, reset: null,
      fetchedAt: new Date(at).toISOString(),
      degraded: note,
      creditUsage: reading.creditUsage,
      workbuddyDailyReward: reading.dailyReward,
    };
  };

  const local = (server: string | null, note: string | null): AgentSnapshot => {
    const result = readWorkbuddyUsage(paths.workbuddyDb);
    if (!result) {
      return {
        id, name: label, health: 'no-data', hasReading: false, primary: absoluteMetric(null, null),
        secondary: null, burn: null, reset: null, fetchedAt: new Date(now()).toISOString(),
        source: 'manual',
        degraded: ['本机未找到可统计的积分记录',
          note ?? (server ? `由「${server}」读取` : '未配置 MCP 积分服务')].join('；'),
      };
    }
    return compose({
      cumulative: result.used,
      since: null,
      total: null,
      note: ['本机累计', `${result.sessions} 个会话`, note ?? (server ? `「${server}」不可用，显示本机记录` : '未配置 MCP 积分服务'),
        '不代表完整账户额度'].join(' · '),
      creditUsage: creditUsage(result.used, 'local', fingerprint(paths.workbuddyDb)),
    });
  };

  return {
    id,
    get cacheScope() { return cacheScope(); },
    label,
    async probe(): Promise<ProbeResult> {
      const b = binding();
      if (!b) {
        if (id === 'workbuddy' && hasWorkbuddyCredentials()) return { ok: true, credentialType: 'unknown' };
        return sources.config().localFallback === false
          ? { ok: false, credentialType: 'none', health: 'no-data', reason: '未配置 MCP 积分服务' }
          : { ok: true, credentialType: 'none' };
      }
      if (!serverFor(b)) {
        return { ok: false, credentialType: 'none', health: 'no-data',
          reason: `MCP 服务「${b.server}」未在 mcp.json 中定义` };
      }
      return { ok: true, credentialType: 'unknown' };
    },
    async read(signal: AbortSignal): Promise<AgentSnapshot> {
      const checkedAt = new Date(now()).toISOString();
      const b = binding();
      const configured = sources.config().localFallback !== false;
      const readDirect = async (): Promise<AgentSnapshot> => {
        const scope = cacheScope();
        try {
          const reading = await readWorkbuddyDirect(signal);
          // 总量为 0 时算不出剩余比例：不显示成 0%（耗尽），改为只报累计已用、不推断上限
          if (reading.total <= 0) return compose({
            cumulative: reading.used, since: null, total: null,
            note: `官方累计已用 ${reading.used}；套餐总量为 0，无法计算剩余比例`,
            creditUsage: creditUsage(reading.used, 'provider', scope, reading.total, reading.counter),
            dailyReward: reading.reward ? { ...reading.reward, checkedAt } : undefined,
          });
          return { id, name: label, health: 'ok', source: 'api', fetchedAt: new Date(now()).toISOString(),
            primary: { kind: 'ratio', ratio: Math.min(1, reading.remaining / reading.total),
              remaining: reading.remaining, limit: reading.total, unit: 'point', resetsAt: null,
              window: { kind: 'custom', durationMs: null, startsAt: null } },
            secondary: null, burn: null, reset: null, degraded: `官方剩余积分；已用 ${reading.used} / 总量 ${reading.total}`,
            creditUsage: creditUsage(reading.used, 'provider', scope, reading.total, reading.counter),
            workbuddyDailyReward: reading.reward ? { ...reading.reward, checkedAt } : undefined };
        } catch (error) {
          // 401/403 是登录态失效：如实标 auth-required，不与网络不可达混为一谈
          const status = (error as { status?: unknown }).status;
          const expired = status === 401 || status === 403;
          return placeholder(expired ? 'auth-required' : 'unreachable',
            expired ? 'WorkBuddy 登录态已失效，请重新登录' : 'WorkBuddy 官方积分查询失败');
        }
      };
      if (b) {
        const server = serverFor(b);
        if (!server) {
          if (id === 'workbuddy' && hasWorkbuddyCredentials()) return readDirect();
          return configured
            ? local(b.server, `MCP 服务「${b.server}」未在 mcp.json 中定义，显示本机记录`)
            : placeholder('no-data', `MCP 服务「${b.server}」未定义`);
        }
        const scope = cacheScope();
        let session: McpSession | null = null;
        try {
          session = await openMcpSession(server);
          if (signal.aborted) throw new Error('aborted');
          const tool = b.tool ?? pickTool(await session.listTools(), id)?.name;
          if (!tool) throw new Error('MCP 服务未提供可识别的积分工具');
          const args = { ...b.args };
          if (options.injectToolArgs !== false) Object.assign(args, { tool, agent: id });
          const { value } = await session.callTool(tool, args);
          const parsed = parseCreditPayload(value);
          if (!parsed) throw new Error('MCP 工具返回的结构中没有积分字段');
          const observed = parsed.inferredUsed ? undefined : creditUsage(parsed.used, 'provider',
            fingerprint(scope, tool), parsed.total, parsed.since, parsed.label, parsed.creditCounter);
          const dailyReward = parsed.dailyReward ? { ...parsed.dailyReward, checkedAt } : undefined;
          if (id === 'workbuddy' && parsed.remaining !== undefined && parsed.total !== null && parsed.total > 0) {
            return { id, name: label, health: 'ok', source: 'api', fetchedAt: new Date(now()).toISOString(),
              primary: { kind: 'ratio', ratio: Math.min(1, parsed.remaining / parsed.total), remaining: parsed.remaining,
                limit: parsed.total, unit: 'point', resetsAt: null, window: { kind: 'custom', durationMs: null, startsAt: null } },
              secondary: null, burn: null, reset: null, creditUsage: observed, workbuddyDailyReward: dailyReward };
          }
          return compose({
            cumulative: parsed.used,
            since: parsed.since,
            total: parsed.total,
            note: [parsed.label ? `MCP · ${b.server}/${tool} · ${parsed.label}` : `MCP · ${b.server}/${tool}`,
              ...(parsed.cycleReset ? [parsed.cycleReset] : [])].join(' · '),
            creditUsage: observed,
            dailyReward,
          });
        } catch (error) {
          if (id === 'workbuddy' && hasWorkbuddyCredentials()) return readDirect();
          const reason = error instanceof Error ? error.message : '未知错误';
          return configured ? local(b.server, `MCP 读取失败（${reason}），显示本机记录`)
            : placeholder('unreachable', `MCP 读取失败：${reason}`);
        } finally {
          session?.close();
        }
      }
      if (id === 'workbuddy' && hasWorkbuddyCredentials()) return readDirect();
      if (!configured) return placeholder('no-data', '未配置 MCP 积分服务');
      return local(null, null);
    },
  };
}

function absoluteMetric(used: number | null, total: number | null): AbsoluteMetric {
  return { kind: 'absolute', value: used ?? 0, unit: 'point', threshold: total };
}

function dayTime(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 该 agent 的阈值周期窗口；未设周期阈值时返回 null（只报累计，不滚动） */
function thresholdWindow(
  id: CreditAgentId,
  config: CreditsConfig,
  now: number,
): { from: string; to: string } | null {
  const threshold = config.creditThresholds?.[id];
  if (!threshold) return null;
  return periodWindow(threshold.period, now, threshold.days ?? 7);
}

function dateOf(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** WorkBuddy：workbuddy.db 的 session_usage.credit_json 按会话累计（只读，不写库） */
export interface LocalUsage {
  /** 日志里的累计消耗；不是本期值 */
  used: number;
  sessions: number;
  updatedAt: number;
}

export function readWorkbuddyUsage(dbPath: string): LocalUsage | null {
  if (!existsSync(dbPath)) return null;
  const rows = readSessionUsageRows(dbPath);
  if (!rows) return null;
  let used = 0;
  let sessions = 0;
  let updatedAt = 0;
  for (const row of rows) {
    const parsed = sumCredits(row.creditJson);
    if (parsed === null) continue;
    used += parsed;
    sessions += 1;
    if (Number.isFinite(row.updatedAt) && row.updatedAt > updatedAt) updatedAt = row.updatedAt;
  }
  return sessions > 0 ? { used, sessions, updatedAt } : null;
}

interface SessionUsageRow { creditJson: string | null; updatedAt: number }

function toRow(row: Record<string, unknown>): SessionUsageRow {
  return {
    creditJson: typeof row['credit_json'] === 'string' ? row['credit_json'] : null,
    updatedAt: Number(row['updated_at']) || 0,
  };
}

const SQL = 'SELECT credit_json, updated_at FROM session_usage WHERE credit_json IS NOT NULL';
const require = createRequire(import.meta.url);

/** node:sqlite 实验阶段加过启动标志；宿主 Node 起不来时退回 sqlite3 命令行（两者都只读） */
function readSessionUsageRows(dbPath: string): SessionUsageRow[] | null {
  try {
    const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite');
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      return (db.prepare(SQL).all() as Array<Record<string, unknown>>).map(toRow);
    } finally {
      db.close();
    }
  } catch {
    // 宿主不支持 node:sqlite，尝试命令行
  }
  try {
    const out = execFileSync('sqlite3', ['-readonly', '-json', dbPath, SQL],
      { encoding: 'utf8', timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'] });
    const parsed: unknown = JSON.parse(out.trim() || '[]');
    return Array.isArray(parsed) ? parsed.map((raw) => toRow(raw as Record<string, unknown>)) : null;
  } catch {
    return null;
  }
}

function sumCredits(raw: unknown): number | null {
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : null;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  let sum = 0;
  for (const item of Object.values(value as Record<string, unknown>)) {
    if (typeof item === 'number' && Number.isFinite(item) && item > 0) sum += item;
  }
  return sum > 0 ? sum : null;
}

/** 只读 MCP 探测：列出服务与工具，供设置页生成绑定选择；不调用任何工具 */
export async function probeMcpServers(
  servers: Record<string, McpServerConfig>,
  names: readonly string[],
  timeoutMs = 6000,
): Promise<McpProbeReport[]> {
  const reports: McpProbeReport[] = [];
  for (const name of names) {
    const server = servers[name];
    if (!server) continue;
    let session: McpSession | null = null;
    try {
      session = await openMcpSession(server, { timeoutMs });
      const tools = await session.listTools();
      reports.push({
        server: name, label: name, health: 'ok',
        tools: tools.map((tool) => ({ name: tool.name, ...(tool.description ? { description: tool.description.slice(0, 160) } : {}) })),
      });
    } catch (error) {
      reports.push({ server: name, label: name, health: 'unreachable', tools: [],
        note: error instanceof Error ? error.message.slice(0, 160) : '连接失败' });
    } finally {
      session?.close();
    }
  }
  return reports;
}
