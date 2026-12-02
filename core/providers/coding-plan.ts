// Coding Plan 额度查询的共享解析（Claude Code / Z Code 共用）。
// 路由与字段对齐 ccSwitch v4.0.20：
// - src/config/codingPlanProviders.ts
// - src-tauri/src/services/coding_plan.rs
// - src-tauri/src/services/balance.rs（智谱无套餐时回落余额）
// Kimi 实际响应比 ccSwitch 解析器多一层 `usages.limit_5h/limit_month_total`，
// 这里同时兼容旧 `usage` 结构。
import type { RatioMetric, WindowKind } from '../types.js';

export type FetchLike = (
  input: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal; method?: 'GET'; redirect?: 'error' },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface QuotaMeters {
  primary: RatioMetric;
  secondary: RatioMetric | null;
}

const FIVE_HOUR_MS = 5 * 3600_000;
const WEEK_MS = 7 * 86400_000;
const DAY_MS = 86_400_000;

/** 额度通道失败分类：401/403 映射 auth（锁定态），其余视为不可达 */
export type QuotaFailure = 'auth' | 'unreachable';

/** HTTP 状态码 → 失败分类；供各通道与 zcode provider 统一判定 */
export function quotaFailureOf(status: number): QuotaFailure {
  return status === 401 || status === 403 ? 'auth' : 'unreachable';
}

export interface HttpFetchResult {
  ok: boolean;
  payload: unknown;
  /** ok=false 时的失败分类与 HTTP 状态码（网络错误时为 null） */
  reason: QuotaFailure;
  status: number | null;
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);

function parseNum(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n));
}

/** 重置时间兼容 ISO 字符串与 epoch 秒/毫秒 */
export function extractResetIso(value: unknown): string | null {
  if (typeof value === 'string') {
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? null : new Date(ms).toISOString();
  }
  const n = parseNum(value);
  if (n === null || n <= 0) return null;
  const ms = n < 1_000_000_000_000 ? n * 1000 : n;
  return new Date(ms).toISOString();
}

function ratioMetric(
  ratio: number,
  kind: WindowKind,
  resetsAt: string | null,
  durationMs: number | null,
): RatioMetric {
  return {
    kind: 'ratio',
    ratio: clamp01(ratio),
    remaining: null,
    limit: null,
    unit: 'pct',
    resetsAt,
    window: {
      kind,
      durationMs,
      startsAt: resetsAt !== null && durationMs !== null
        ? new Date(Date.parse(resetsAt) - durationMs).toISOString()
        : null,
    },
  };
}

export async function fetchJson(
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal | undefined,
  fetchImpl: FetchLike,
): Promise<HttpFetchResult> {
  try {
    const res = await fetchImpl(url, { headers, ...(signal ? { signal } : {}) });
    if (!res.ok) return { ok: false, payload: null, reason: quotaFailureOf(res.status), status: res.status };
    return { ok: true, payload: await res.json(), reason: 'unreachable', status: res.status };
  } catch {
    return { ok: false, payload: null, reason: 'unreachable', status: null };
  }
}

// ── 智谱 GLM ────────────────────────────────────────────────

export function zhipuQuotaUrl(baseUrl: string): string | null {
  try {
    return `${new URL(baseUrl).origin}/api/monitor/usage/quota/limit`;
  } catch {
    return null;
  }
}

export function zhipuBalanceUrl(baseUrl: string): string | null {
  try {
    return `${new URL(baseUrl).origin}/api/biz/account/query-customer-account-report`;
  } catch {
    return null;
  }
}

/** 按量账户查套餐时上游回 200 +「当前用户不存在coding plan」 */
export function isZhipuNoPlan(payload: unknown): boolean {
  if (!isRec(payload) || payload['success'] !== false) return false;
  const raw = typeof payload['msg'] === 'string' ? payload['msg'] : '';
  const msg = raw.toLowerCase();
  const compact = msg.replace(/[\s_-]/g, '');
  return compact.includes('codingplan')
    && ['不存在', '没有', '未开通', 'not exist', 'not found', 'not have',
      "doesn't have", 'no coding plan', 'not subscribed'].some((kw) => msg.includes(kw));
}

/** 智谱把认证失败放业务层：HTTP 200 + success:false + code 401/403（2026-11-07 实测） */
export function isZhipuAuthRejected(payload: unknown): boolean {
  if (!isRec(payload) || payload['success'] !== false) return false;
  const code = parseNum(payload['code']);
  return code === 401 || code === 403;
}

interface ZhipuEntry {
  resetMs: number | null;
  percentage: number;
  resetIso: string | null;
}

/** 智谱 limits[] → 5h / 周（旧套餐只有 5h）；percentage 为已用百分比 */
export function parseZhipuQuota(payload: unknown): QuotaMeters | null {
  if (!isRec(payload) || payload['success'] === false) return null;
  const code = payload['code'];
  if (code !== undefined && code !== 0 && code !== 200) return null;
  const data = isRec(payload['data']) ? payload['data'] : null;
  const limits = data && Array.isArray(data['limits']) ? data['limits'].filter(isRec) : [];

  let five: ZhipuEntry | null = null;
  let week: ZhipuEntry | null = null;
  const unclassified: ZhipuEntry[] = [];

  for (const limit of limits) {
    const type = typeof limit['type'] === 'string' ? limit['type'].toLowerCase() : '';
    if (type !== 'tokens_limit' && type !== 'credit_limit') continue;
    const percentage = parseNum(limit['percentage']);
    // percentage 缺失或非法：该窗口没有有效读数，跳过（不按 0% 已用估算成满额）
    if (percentage === null) continue;
    const resetMs = parseNum(limit['nextResetTime']);
    const entry: ZhipuEntry = {
      resetMs,
      percentage,
      resetIso: extractResetIso(limit['nextResetTime']),
    };
    const unit = parseNum(limit['unit']);
    if (unit === 3 && five === null) five = entry;
    else if (unit === 6 && week === null) week = entry;
    else unclassified.push(entry);
  }

  // unit 缺失时按 reset 排序兜底（无 reset 的优先填 5h），对齐 ccSwitch
  unclassified.sort((a, b) => {
    if (a.resetMs === null) return b.resetMs === null ? 0 : -1;
    if (b.resetMs === null) return 1;
    return a.resetMs - b.resetMs;
  });
  for (const entry of unclassified) {
    if (five === null) five = entry;
    else if (week === null) week = entry;
  }

  if (five === null) return null;
  return {
    primary: ratioMetric((100 - five.percentage) / 100, 'fiveHour', five.resetIso, FIVE_HOUR_MS),
    secondary: week === null
      ? null
      : ratioMetric((100 - week.percentage) / 100, 'weekly', week.resetIso, WEEK_MS),
  };
}

/** 智谱账户余额（仅套餐接口回「无 coding plan」时回落） */
export function parseZhipuBalance(payload: unknown): number | null {
  if (!isRec(payload) || payload['success'] === false) return null;
  const data = isRec(payload['data']) ? payload['data'] : payload;
  return parseNum(data['availableBalance']) ?? parseNum(data['balance']);
}

// ── Kimi For Coding ─────────────────────────────────────────

export function kimiUsagesUrl(baseUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return null;
  }
  if (!/(^|\.)kimi\.(com|ai)$/i.test(url.hostname)) return null;
  const path = url.pathname.replace(/\/+$/, '');
  const root = path.endsWith('/coding/v1')
    ? path
    : path.endsWith('/coding') ? `${path}/v1` : '/coding/v1';
  return `${url.origin}${root}/usages`;
}

/**
 * Kimi 额度：
 * - 5h：limits[].detail（limit/remaining）优先，缺失时用 usages.limit_5h.used_ratio
 * - 月：usages.limit_month_total.used_ratio（缺失回落 limit_month_code）
 * - 旧结构：usage.limit/remaining（周窗口）
 * limits 可能含多个窗口的条目（协议演进）：重置时间距今超过 24h 的条目
 * 明确不是 5h 窗口，跳过；重置时间缺失时保持「取第一个」的实测行为。
 */
export function parseKimiQuota(payload: unknown, now: number = Date.now()): QuotaMeters | null {
  if (!isRec(payload)) return null;

  let five: RatioMetric | null = null;
  const limits = Array.isArray(payload['limits']) ? payload['limits'].filter(isRec) : [];
  for (const item of limits) {
    const detail = isRec(item['detail']) ? item['detail'] : null;
    if (!detail) continue;
    const resetIso = extractResetIso(detail['resetTime']);
    if (resetIso !== null && Date.parse(resetIso) - now > DAY_MS) continue; // 远期重置不是 5h 窗口
    const limit = parseNum(detail['limit']);
    const remaining = parseNum(detail['remaining']);
    if (limit === null || limit <= 0 || remaining === null) continue;
    five = ratioMetric(remaining / limit, 'fiveHour', resetIso, FIVE_HOUR_MS);
    break;
  }

  let secondary: RatioMetric | null = null;
  const usages = isRec(payload['usages']) ? payload['usages'] : null;
  if (five === null && usages && isRec(usages['limit_5h'])) {
    const used = parseNum(usages['limit_5h']['used_ratio']);
    if (used !== null) {
      five = ratioMetric(1 - used, 'fiveHour', extractResetIso(usages['limit_5h']['reset_time']), FIVE_HOUR_MS);
    }
  }
  if (usages) {
    const month = isRec(usages['limit_month_total'])
      ? usages['limit_month_total']
      : isRec(usages['limit_month_code']) ? usages['limit_month_code'] : null;
    if (month) {
      const used = parseNum(month['used_ratio']);
      if (used !== null) {
        // 月窗口长度因账号而异，不伪造 duration/startsAt
        secondary = ratioMetric(1 - used, 'monthly', extractResetIso(month['reset_time']), null);
      }
    }
  }
  if (secondary === null && isRec(payload['usage'])) {
    const usage = payload['usage'];
    const limit = parseNum(usage['limit']);
    const remaining = parseNum(usage['remaining']);
    if (limit !== null && limit > 0 && remaining !== null) {
      secondary = ratioMetric(remaining / limit, 'weekly', extractResetIso(usage['resetTime']), WEEK_MS);
    }
  }

  if (five === null) return secondary === null ? null : { primary: secondary, secondary: null };
  return { primary: five, secondary };
}
