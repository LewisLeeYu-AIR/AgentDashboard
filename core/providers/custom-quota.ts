import { createHash } from 'node:crypto';
import { QUOTA_ID_PREFIX, QUOTA_TEMPLATES, QUOTA_TOOL_ID, quotaUrl, type QuotaSource } from '../quota-sources.js';
import { createPlaceholderSnapshot } from '../snapshot.js';
import type { AgentSnapshot, Health, Metric, RatioMetric, Unit, UsageProvider, WindowKind } from '../types.js';
import { queryFetch } from './transport.js';

type Reading = { primary: Metric; secondary?: Metric } | { health: Exclude<Health, 'ok'>; message: string };
const MAX_RESPONSE_BYTES = 512 * 1024;
const HOUR = 3_600_000;

function at(value: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((current, key) => current !== null && typeof current === 'object'
    && Object.hasOwn(current, key) ? (current as Record<string, unknown>)[key] : undefined, value);
}

function amount(value: unknown): number | null {
  if (typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value.trim())) value = Number(value);
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function iso(value: unknown): string | null {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
}

function balance(value: number, unit: Unit): Metric {
  return { kind: 'absolute', value, unit, threshold: null };
}

function ratio(remaining: number, limit: number, unit: Unit, kind: WindowKind = 'custom',
  resetsAt: string | null = null, durationMs: number | null = null, startsAt: string | null = null): RatioMetric {
  return { kind: 'ratio', ratio: Math.min(1, remaining / limit), remaining, limit, unit, resetsAt,
    window: { kind, durationMs, startsAt } };
}

function failure(health: Exclude<Health, 'ok'>, message: string): Reading {
  return { health, message };
}

function noReading(): Reading {
  return failure('no-data', '响应未提供有效的剩余额度，请检查接口或字段映射');
}

function readNewApi(value: unknown, source: QuotaSource): Reading {
  const code = at(value, 'code');
  if (code === 401 || code === 403 || (typeof code === 'string' && code.startsWith('AUTH_'))) {
    return failure('auth-required', 'New API 拒绝了访问令牌或用户 ID');
  }
  const quota = amount(at(value, 'data.quota'));
  return at(value, 'success') === true && quota !== null
    ? { primary: balance(quota / (source.quotaPerUnit ?? 500_000), 'usd') } : noReading();
}

function readSub2Api(value: unknown): Reading {
  if (at(value, 'status') === 'expired') return failure('no-data', 'Sub2API 的 API Key 已到期');
  if (at(value, 'isValid') === false) return failure('auth-required', 'Sub2API 的 API Key 无效');
  const metrics: Metric[] = [];
  const limits = at(value, 'rate_limits');
  if (Array.isArray(limits)) {
    const windows = [ ['5h', 'fiveHour', 5], ['7d', 'weekly', 168], ['1d', 'custom', 24] ] as const;
    for (const [window, kind, hours] of windows) {
      const entry = limits.find((item: unknown) => at(item, 'window') === window);
      const limit = amount(at(entry, 'limit'));
      const left = amount(at(entry, 'remaining'));
      if (limit !== null && limit > 0 && left !== null && left >= 0) {
        metrics.push(ratio(left, limit, 'usd', kind, iso(at(entry, 'reset_at')), hours * HOUR, iso(at(entry, 'window_start'))));
      }
    }
  }
  for (const [period, kind, hours] of [['weekly', 'weekly', 168], ['monthly', 'monthly', null], ['daily', 'custom', 24]] as const) {
    const limit = amount(at(value, `subscription.${period}_limit_usd`));
    const used = amount(at(value, `subscription.${period}_usage_usd`));
    if (limit !== null && limit > 0 && used !== null && used >= 0) {
      metrics.push(ratio(Math.max(0, limit - used), limit, 'usd', kind, null, hours === null ? null : hours * HOUR));
    }
  }
  const left = amount(at(value, 'remaining')) ?? amount(at(value, 'quota.remaining'));
  const limit = amount(at(value, 'quota.limit'));
  const wallet = amount(at(value, 'balance'));
  if (wallet !== null) metrics.push(balance(wallet, 'usd'));
  else if (left !== null && left >= 0) metrics.push(limit !== null && limit > 0 ? ratio(left, limit, 'usd') : balance(left, 'usd'));
  const [primary, secondary] = metrics;
  if (primary) return { primary, secondary };
  return left === -1 ? failure('no-data', '此 Sub2API 套餐没有额度上限') : noReading();
}

function readMappedJson(value: unknown, source: QuotaSource): Reading {
  const measured = amount(at(value, source.valuePath!));
  const unit = source.unit!;
  if (measured === null) return noReading();
  if (!source.limitPath && unit !== 'pct') return measured >= 0 || unit === 'usd' || unit === 'cny'
    ? { primary: balance(measured, unit) } : noReading();
  const limit = unit === 'pct' ? 100 : amount(at(value, source.limitPath!));
  if (limit === null || limit <= 0 || measured < 0 || unit === 'pct' && measured > 100) return noReading();
  const left = source.valueMode === 'used' ? Math.max(0, limit - measured) : measured;
  const resetsAt = source.resetsAtPath ? iso(at(value, source.resetsAtPath)) : null;
  const duration = { fiveHour: 5 * HOUR, weekly: 168 * HOUR, monthly: null, custom: null }[source.window ?? 'custom'];
  const metric = ratio(left, limit, unit, source.window, resetsAt, duration);
  return { primary: unit === 'pct' ? { ...metric, remaining: null, limit: null } : metric };
}

export function decorateQuotaSnapshot(snapshot: AgentSnapshot, source: QuotaSource): AgentSnapshot {
  return { ...snapshot, name: source.name.trim(), toolId: QUOTA_TOOL_ID, providerName: QUOTA_TEMPLATES[source.template] };
}

export function createQuotaProvider(source: QuotaSource, env: NodeJS.ProcessEnv = process.env): UsageProvider {
  const id = `${QUOTA_ID_PREFIX}${source.id}`;
  const label = source.name.trim();
  const credential = source.credentialEnv ? env[source.credentialEnv]?.trim() : undefined;
  const cacheScope = createHash('sha256').update(JSON.stringify([source, credential])).digest('hex');
  const missingCredential = source.credentialEnv && (!credential || /[^\x21-\x7e]/.test(credential));
  const unavailable = (health: Exclude<Health, 'ok'>, degraded: string) =>
    decorateQuotaSnapshot({ ...createPlaceholderSnapshot(id, label, health), hasReading: false, degraded }, source);
  return {
    id, label, cacheScope,
    async probe() { return { ok: true, credentialType: source.credentialEnv ? 'apikey' : 'none' }; },
    async read(signal) {
      if (missingCredential) return unavailable('auth-required', '凭据环境变量缺失或格式无效，请检查启动 AgentDashboard 的环境');
      const url = quotaUrl(source.url)!;
      if (source.template === 'new-api') url.pathname = `${url.pathname.replace(/\/+$|\/api\/user\/self\/?$/g, '')}/api/user/self`;
      if (source.template === 'sub2api') url.pathname = `${url.pathname.replace(/\/+$/, '').replace(/\/v1(?:\/usage)?$/, '')}/v1/usage`;
      const headers: Record<string, string> = { accept: 'application/json' };
      if (credential && source.authHeader === 'x-api-key') headers['x-api-key'] = credential;
      else if (credential) headers.authorization = `Bearer ${credential}`;
      if (source.userId) headers['new-api-user'] = source.userId;
      let response: Response;
      try { response = await queryFetch(url.href, { method: 'GET', headers, signal }, MAX_RESPONSE_BYTES); }
      catch { return unavailable('unreachable', '额度接口查询失败，请检查地址和网络'); }
      if (response.status === 401 || response.status === 403) return unavailable('auth-required', '额度接口拒绝了凭据');
      if (!response.ok) return unavailable('unreachable', `额度接口返回 HTTP ${response.status}`);
      let value: unknown;
      try { value = await response.json(); }
      catch { return unavailable('no-data', '额度接口未返回有效的 JSON'); }
      const reading = source.template === 'new-api' ? readNewApi(value, source)
        : source.template === 'sub2api' ? readSub2Api(value) : readMappedJson(value, source);
      if ('health' in reading) return unavailable(reading.health, reading.message);
      return decorateQuotaSnapshot({ id, name: label, health: 'ok', primary: reading.primary,
        secondary: reading.secondary ?? null, burn: null, reset: null, fetchedAt: new Date().toISOString(), source: 'api' }, source);
    },
  };
}
