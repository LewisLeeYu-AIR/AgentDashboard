import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import * as zlib from 'node:zlib';
import { parse } from 'yaml';
import type { AgentSnapshot, UsageProvider, CounterMetric } from '../types.js';
import { createPlaceholderSnapshot } from '../snapshot.js';
import { fetchClaudeQuota, resolveClaudeQuotaSource } from './claude-code.js';
import { queryFetch } from './transport.js';

type Rec = Record<string, any>;
const record = (v: unknown): Rec => v && typeof v === 'object' && !Array.isArray(v) ? v as Rec : {};
const yaml = (path: string): any => { try { return parse(readFileSync(path, 'utf8'), { maxAliasCount: 50 }); } catch { return {}; } };
const json = (path: string): any => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return {}; } };
const hash = (v: string) => createHash('sha256').update(v).digest('hex').slice(0, 16);
export function toolHomes(env: NodeJS.ProcessEnv = process.env) {
  return { dsh: env.DSH_HOME?.trim() || join(homedir(), '.dsh'),
    hermes: env.HERMES_HOME?.trim() || (process.platform === 'win32'
      ? join(env.LOCALAPPDATA?.trim() || join(homedir(), 'AppData', 'Local'), 'hermes') : join(homedir(), '.hermes')) };
}
interface Config { key: string; name: string; label?: string; base: string; token: string; usageProvider?: string; oauth?: boolean; issuer?: string }
const PROVIDER_LABELS: Rec = { deepseek:'DeepSeek', kimi:'Kimi', zhipu:'智谱', openrouter:'OpenRouter', nous:'Nous Portal', anthropic:'Anthropic', 'openai-codex':'OpenAI Codex', custom:'自定义端点' };
const displayProvider = (id: string) => PROVIDER_LABELS[id] ?? (id ? id[0].toUpperCase() + id.slice(1) : id);
function dshConfigs(home: string): Config[] {
  const credentials = record(yaml(join(home, '.credentials.yaml')));
  const providers = new Map<string, Config>();
  const homePatch = yaml(join(home, 'cordis.patch.yml'));
  const entry = (patch: any) => Array.isArray(patch) ? patch.find((v: any) => v?.id === 'llm-pi-ai') : null;
  for (const profile of ['web', 'desktop', 'headless', 'acp']) {
    const patch = yaml(join(home, 'profiles', profile, 'cordis.patch.yml'));
    const config = entry(homePatch)?.config ?? entry(patch)?.config;
    for (const [key, value] of Object.entries(record(config?.providers))) {
      const p = record(value);
      const token = String(p.apiKey ?? credentials.refs?.[p.apiKeyEnv] ?? process.env[p.apiKeyEnv] ?? '');
      const base = String(p.baseURL ?? p.baseUrl ?? '');
      let identity = `${key}:${hash(base)}`;
      if (providers.get(identity)?.token !== undefined && providers.get(identity)?.token !== token) identity = `${key}@${profile}:${hash(base)}`;
      if (!providers.has(identity)) providers.set(identity, { key: identity, usageProvider:key, name: String(p.displayName ?? key), base, token });
    }
  }
  const grant = credentials.records?.['deepseek-account-platform/default'];
  if (grant?.kind === 'grant' && grant.payload?.token) providers.set('account', {
    key: 'account', name: 'DeepSeek 账号', base: 'https://platform.deepseek.com',
    token: String(grant.payload.token), issuer: String(grant.payload.issuer), oauth: true });
  return [...providers.values()];
}
function hermesConfigs(home: string): Config[] {
  const config = record(yaml(join(home, 'config.yaml')));
  const auth = record(json(join(home, 'auth.json')));
  const env: Record<string, string> = {};
  try { for (const line of readFileSync(join(home, '.env'), 'utf8').split('\n')) {
    const match = line.match(/^\s*(?:export\s+)?([A-Z_0-9]+)\s*=\s*(.*?)\s*$/);
    if (match) env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
  } } catch { /* 无凭据文件 */ }
  const get = (key: string) => process.env[key] ?? env[key] ?? '';
  const knownBases: Rec = { deepseek: 'https://api.deepseek.com', kimi: 'https://api.kimi.com', zhipu: 'https://open.bigmodel.cn' };
  const found = new Map<string, Config>();
  const tokenRanks = new Map<string, number>();
  // name 用于匹配 state.db 的 billing_provider（小写 provider id）；label 仅用于卡片显示。
  // 凭据条目的 label 常是环境变量名（如 DEEPSEEK_API_KEY），不能当服务商名。
  // 同一端点常被 auth.json 凭据池、custom_providers、model 段反复描述，按端点合并成一张卡。
  const add = (name: unknown, base: unknown, token: unknown, label?: unknown, explicit = false) => {
    const id = String(name ?? '').trim().toLowerCase();
    if (!id || id === 'auto') return;
    const url = String(base ?? '').trim() || String(knownBases[id] ?? get('OPENAI_BASE_URL'));
    let identityUrl = url;
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'https:' && parsed.hostname.toLowerCase() === 'api.deepseek.com' && ['', '/', '/v1', '/v1/'].includes(parsed.pathname) && !parsed.search && !parsed.hash) identityUrl = 'https://api.deepseek.com';
    } catch { /* 保留原端点作为标识 */ }
    const dedup = identityUrl ? hash(identityUrl) : id;
    const value = typeof token === 'string' ? token.trim() : '';
    const rank = value ? (explicit ? 2 : 1) : 0;
    if (found.has(dedup)) {
      const existing = found.get(dedup)!;
      if (rank > (tokenRanks.get(dedup) ?? 0)) { existing.token = value; tokenRanks.set(dedup, rank); }
      return;
    }
    const raw = String(label ?? '').trim();
    const display = /^[A-Z0-9_]+$/.test(raw) ? '' : raw;
    found.set(dedup, { key: `${id}:${hash(url)}`, name: id, ...(display ? { label: display } : {}), base: url, token: value });
    tokenRanks.set(dedup, rank);
  };
  // Hermes 把已配置的服务商凭据放在 auth.json，config.yaml 只保存默认模型选择。
  for (const [id, raw] of Object.entries(record(auth.providers))) {
    const p = record(raw);
    add(id, p.base_url ?? p.baseURL, p.api_key ?? p.apiKey, p.label ?? p.display_name, true);
  }
  for (const [id, pool] of Object.entries(record(auth.credential_pool))) {
    if (!Array.isArray(pool)) continue;
    for (const raw of pool) {
      const p = record(raw);
      const source = String(p.source ?? '');
      const envName = source.startsWith('env:') ? source.slice(4) : '';
      add(id, p.base_url ?? p.baseURL, p.api_key || (envName && /^[A-Z_][A-Z_0-9]*$/.test(envName) ? get(envName) : ''), p.label, Boolean(p.api_key));
    }
  }
  const model = typeof config.model === 'string' ? {} : record(config.model);
  add(model.provider ?? model.name, model.base_url ?? model.baseURL,
    model.api_key || get('OPENAI_API_KEY'), model.label, Boolean(model.api_key));
  for (const [key, raw] of [
    ...(Array.isArray(config.custom_providers) ? config.custom_providers.map((p: Rec, i: number): [string, Rec] => [String(p.name ?? i), p]) : []),
    ...Object.entries(record(config.providers)).map(([k, v]): [string, Rec] => [k, record(v)]),
  ] as [string, Rec][]) {
    const p = record(raw);
    const id = String(p.provider ?? key ?? '');
    add(id, p.base_url ?? p.baseURL,
      p.api_key || p.apiKey || get(String(p.api_key_env ?? `${id.toUpperCase()}_API_KEY`)), p.label ?? p.name, Boolean(p.api_key || p.apiKey));
  }
  return [...found.values()];
}
interface Usage { value: number; at: number }
/** 官方额度接口的响应都是小 JSON；超过即视为异常响应，不整体读入内存 */
const MAX_QUOTA_RESPONSE_BYTES = 256 * 1024;
async function readOfficialQuota(config: Config, signal: AbortSignal, fetchImpl: typeof queryFetch = queryFetch): Promise<{ reading: { primary: AgentSnapshot['primary']; secondary: AgentSnapshot['secondary'] } | null; failure: 'auth' | 'unreachable' | null; note: string } | null> {
  let host: string;
  try { const u = new URL(config.base); if (u.protocol !== 'https:') return null; host = u.hostname.toLowerCase(); } catch { return null; }
  const deepseek = host === 'api.deepseek.com';
  const mimoBalance = host === 'api.xiaomimimo.com';
  const mimoPlan = host === 'token-plan-cn.xiaomimimo.com';
  if (!deepseek && !mimoBalance && !mimoPlan) return null;
  if (!config.token) return { reading:null, failure:null, note:'未找到对应服务商凭据' };
  try {
    // 请求目标按 host 白名单守卫选择固定官方端点字面量，config.base 只做选择不进入 URL。
    // 传输函数经参数注入调用（同 claude-code.ts 的 fetchImpl 模式）。
    let response: Awaited<ReturnType<typeof queryFetch>>;
    if (host === 'api.deepseek.com') response = await fetchImpl('https://api.deepseek.com/user/balance', { headers:{ Authorization:`Bearer ${config.token}` }, signal }, MAX_QUOTA_RESPONSE_BYTES);
    else if (host === 'api.xiaomimimo.com') response = await fetchImpl('https://api.xiaomimimo.com/v1/platform/balance', { headers:{ Authorization:`Bearer ${config.token}` }, signal }, MAX_QUOTA_RESPONSE_BYTES);
    else if (host === 'token-plan-cn.xiaomimimo.com') response = await fetchImpl('https://token-plan-cn.xiaomimimo.com/v1/platform/token_plan', { headers:{ Authorization:`Bearer ${config.token}` }, signal }, MAX_QUOTA_RESPONSE_BYTES);
    else return { reading:null, failure:null, note:'服务商额度查询失败' };
    if (!response.ok) return { reading:null, failure:response.status === 401 || response.status === 403 ? 'auth' : 'unreachable', note:'服务商额度查询失败' };
    const body = record(await response.json());
    if (mimoPlan) {
      const q = record(body.quota), total = q.total_credits, remaining = q.remaining_credits;
      if (typeof total !== 'number' || typeof remaining !== 'number' || !Number.isSafeInteger(total) || !Number.isSafeInteger(remaining) || total <= 0 || remaining < 0 || remaining > total) throw new Error('invalid quota');
      const date = (v: unknown) => typeof v === 'string' && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(v) && Number.isFinite(Date.parse(v.replace(' ', 'T')+'Z')) ? new Date(v.replace(' ', 'T')+'Z').toISOString() : null;
      const startsAt = date(body.period?.start_at), resetsAt = date(body.period?.end_at);
      return { reading:{ primary:{ kind:'ratio', ratio:remaining/total, remaining, limit:total, unit:'point', resetsAt, window:{kind:'custom', startsAt, durationMs:startsAt && resetsAt && Date.parse(resetsAt)>Date.parse(startsAt) ? Date.parse(resetsAt)-Date.parse(startsAt) : null} }, secondary:null }, failure:null, note:'小米 MiMo Token Plan 个人版周期积分' };
    }
    const infos = Array.isArray(body.balance_infos) ? body.balance_infos : [];
    const info = infos.map(record).find((x: Rec) => x.currency === 'CNY' || x.currency === 'USD');
    if (!info) throw new Error('invalid currency');
    const amount = (v: unknown) => typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : null;
    const unit = info.currency === 'CNY' ? 'cny' as const : 'usd' as const;
    const total = amount(deepseek ? info.total_balance : info.total_available);
    const frozen = mimoBalance ? amount(info.frozen_balance) : 0;
    if (total === null || frozen === null || frozen > total) throw new Error('invalid balance');
    return { reading:{ primary:{kind:'absolute', value:total-frozen, unit, threshold:null}, secondary:null }, failure:null, note:deepseek ? 'DeepSeek 账户总余额' : '小米 MiMo 可用余额，包含可用授信并扣除冻结金额' };
  } catch { return { reading:null, failure:'unreachable', note:'服务商额度查询失败' }; }
}
export function readDshUsage(home: string, provider: string, from: number): Usage | null {
  const seen = new Map<string, Usage>();
  function walk(dir: string, depth = 0) {
    if (depth > 3 || !existsSync(dir)) return;
    const files = readdirSync(dir, { withFileTypes: true });
    for (const f of files) if (f.isDirectory()) walk(join(dir, f.name), depth + 1);
    const versions = files.filter(f => /^session\.v\d+\.jsonl(?:\.zstd)?$/.test(f.name))
      .sort((a,b) => Number(b.name.match(/v(\d+)/)?.[1]) - Number(a.name.match(/v(\d+)/)?.[1]));
    const latest = versions[0];
    if (!latest) return;
    const path = join(dir, latest.name);
    let buffer = readFileSync(path);
    if (latest.name.endsWith('.zstd')) {
      const parts: Buffer[] = [];
      const magic = Buffer.from([0x28,0xb5,0x2f,0xfd]);
      for (let start = 0; start < buffer.length;) {
        const end = buffer.indexOf(magic, start + 4);
        try { parts.push(zlib.zstdDecompressSync(buffer.subarray(start, end < 0 ? undefined : end))); } catch { break; }
        if (end < 0) break;
        start = end;
      }
      buffer = Buffer.concat(parts);
    }
    const lines = buffer.toString('utf8').split('\n'); lines.pop();
    for (const line of lines) try {
      const r = JSON.parse(line); const d = r.data; const source = d?.message?.source;
      if (r.type !== 'assistant/message' || d?.surfaceOp || source?.provider !== provider || !d.message?.id) continue;
      const at = typeof r.time === 'number' ? r.time : Date.parse(r.time);
      const u = d.usage; const total = u?.totalTokens;
      if (at >= from && Number.isSafeInteger(total) && total >= 0) seen.set(`${dir}:${d.message.id}`, { value: total, at });
    } catch { /* 部分行等待下一次读取 */ }
  }
  walk(join(home, 'sessions'));
  // 逐行累加：Math.max(...rows) 在约 12 万条以上会超出参数个数上限
  let value = 0, at = -Infinity;
  for (const row of seen.values()) { value += row.value; if (row.at > at) at = row.at; }
  return seen.size ? { value, at } : null;
}
type HermesReason = 'ok' | 'unavailable' | 'unsupported' | 'empty';
interface HermesState { usage: Usage | null; reason: HermesReason }
/** 只读 Hermes state.db。session_model_usage 是按模型明细，优先于 sessions 的会话汇总，避免重复计数。 */
function readHermesUsage(home: string, provider: string, base: string, from: number): HermesState {
  const path = join(home, 'state.db');
  if (!existsSync(path)) return { usage: null, reason: 'empty' };
  try {
    const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
    // 只以只读方式打开：state.db 归 Hermes 所有，本应用不写入、也不替它做 WAL 恢复。
    // 写入方异常退出后只读连接可能打不开（CANTOPEN），此时走下面的 unavailable 分支如实说明，
    // 等 Hermes 自身重启恢复后再读。
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Rec[]).map(r => String(r.name)));
      const cols = (table: string) => new Set(tables.has(table)
        ? (db.prepare(`PRAGMA table_info(${table})`).all() as Rec[]).map(r => String(r.name)) : []);
      const args = [provider.toLowerCase(), base, from / 1000];
      const sum = (sql: string): Usage | null => {
        const row = db.prepare(sql).get(...args) as Rec | undefined;
        if (!row || !Number(row.n)) return null;
        const value = Number(row.value);
        return Number.isSafeInteger(value) && value >= 0
          ? { value, at: Number(row.at) || statSync(path).mtimeMs } : null;
      };
      const filter = "LOWER(COALESCE(billing_provider,'')) = ? AND COALESCE(billing_base_url,'') = ?";
      const detailCols = cols('session_model_usage');
      if (['billing_provider','billing_base_url','input_tokens','output_tokens'].every(k => detailCols.has(k))) {
        const time = detailCols.has('last_seen') ? 'last_seen' : detailCols.has('first_seen') ? 'first_seen' : null;
        if (time) {
          const usage = sum(`SELECT COUNT(*) AS n, SUM(COALESCE(input_tokens,0)+COALESCE(output_tokens,0)) AS value, MAX(${time})*1000 AS at FROM session_model_usage WHERE ${filter} AND ${time} >= ?`);
          if (usage) return { usage, reason: 'ok' };
        }
      }
      const sessionCols = cols('sessions');
      if (['billing_provider','billing_base_url','input_tokens','output_tokens','started_at'].every(k => sessionCols.has(k))) {
        const usage = sum(`SELECT COUNT(*) AS n, SUM(COALESCE(input_tokens,0)+COALESCE(output_tokens,0)) AS value, MAX(started_at)*1000 AS at FROM sessions WHERE ${filter} AND started_at >= ?`);
        return { usage, reason: usage ? 'ok' : 'empty' };
      }
      return { usage: null, reason: 'unsupported' };
    } finally { db.close(); }
  } catch { return { usage: null, reason: 'unavailable' }; }
}
export function createToolProviders(homes = toolHomes()): UsageProvider[] {
  return (['deepseek-harness','hermes'] as const).flatMap(tool => {
    const home = tool === 'hermes' ? homes.hermes : homes.dsh;
    const configs = tool === 'hermes' ? hermesConfigs(home) : dshConfigs(home);
    const selected = configs.length ? configs : [{ key:'unconfigured', name:'未配置', base:'', token:'' }];
    return selected.map(config => {
      const id = `${tool}:${hash(config.key)}`;
      const ambiguous = configs.filter(c => (tool === 'hermes' ? c.name === config.name : c.usageProvider === config.usageProvider)).length > 1;
      const shown = config.label ?? displayProvider(config.name);
      const name = `${tool === 'hermes' ? 'Hermes' : 'DeepSeek Harness'} · ${shown}`;
      return { id, label: name, cacheScope: hash(config.token), async probe() { return { ok:true, credentialType:'unknown' as const }; },
        async read(signal, options) {
          const period = options?.tokenCounterPeriod === 'day' ? 'day' : 'week';
          const from = new Date(); from.setHours(0,0,0,0);
          if (period === 'week') from.setDate(from.getDate() - (from.getDay()+6)%7);
          const hermes = ambiguous || tool !== 'hermes' ? null : readHermesUsage(home, config.name, config.base, +from);
          const dsh = ambiguous || tool !== 'deepseek-harness' ? null : readDshUsage(home, config.oauth ? 'deepseek-account' : config.usageProvider ?? '', +from);
          const usage = hermes?.usage ?? dsh;
          const reason: HermesReason = hermes ? hermes.reason : usage ? 'ok' : 'empty';
          const coverage = reason === 'unavailable' ? 'Hermes 本地数据库暂不可用（storage_unavailable），本机用量未统计'
            : reason === 'unsupported' ? '本地数据库缺少用量字段，无法统计本机 Token'
              : reason === 'empty' ? '本机暂无可归属该服务商的用量记录'
                : '仅本机已记录 Token，不含其他设备；会话起点口径';
          const burn: CounterMetric | null = usage ? { kind:'counter', value:usage.value, unit:'token', period, periodStart:from.toISOString() } : null;
          let primary: AgentSnapshot['primary'] | null = null, secondary: AgentSnapshot['secondary'] = null;
          let health: AgentSnapshot['health'] = 'no-data';
          let note = '此服务商账户余额暂不支持查询';
          if (config.oauth) {
            if (config.issuer?.replace(/\/$/,'') !== 'https://platform.deepseek.com') note = '登录 issuer 不匹配，请在 DeepSeek Harness 重新登录';
            else {
              const response = await queryFetch('https://platform.deepseek.com/api/v0/users/get_user_summary', { headers:{ 'x-dsh-auth-token':config.token }, signal }, MAX_QUOTA_RESPONSE_BYTES);
              const body = await response.json() as Rec;
              if (response.status === 401 || response.status === 403 || body.code === 40003) { health='auth-required'; note='请在 DeepSeek Harness 重新登录'; }
              else if (response.ok && body.code === 0) {
                const wallets = body.data?.biz_data;
                const metric = (rows: unknown): AgentSnapshot['primary'] | null => {
                  const values = Array.isArray(rows) ? rows.filter(r=>r.currency === 'CNY').map(r=>Number(r.balance)) : [];
                  return values.length && values.every(Number.isFinite) ? { kind:'absolute', value:values.reduce((a,b)=>a+b,0), unit:'cny', threshold:null } : null;
                };
                primary=metric(wallets?.normal_wallets); secondary=metric(wallets?.bonus_wallets); health=primary ? 'ok' : 'no-data'; note='充值余额；副指标为赠金余额';
              }
            }
          } else {
            const official = await readOfficialQuota(config, signal);
            const source = official ? null : resolveClaudeQuotaSource({ env:{ ANTHROPIC_BASE_URL:config.base, ANTHROPIC_AUTH_TOKEN:config.token } });
            if (official) {
              if (official.reading) { primary=official.reading.primary; secondary=official.reading.secondary; health='ok'; note=official.note; }
              else { health=official.failure === 'auth' ? 'auth-required' : official.failure ? 'unreachable' : 'no-data'; note=official.note; }
            } else if (source) {
              const result=await fetchClaudeQuota(source,signal);
              if (result.reading) { primary=result.reading.primary; secondary=result.reading.secondary; health='ok'; note='服务商账户额度；本机用量仅含明确归属记录'; }
              else { health=result.failure === 'auth' ? 'auth-required' : 'unreachable'; note='服务商查询失败'; }
            }
          }
          // 有额度读数或本机用量才是有效读数，去掉占位标记；否则保留，渲染端不把 0 当读数
          const { hasReading, ...base } = createPlaceholderSnapshot(id,name,health === 'ok' ? 'no-data' : health,new Date().toISOString());
          const measured = primary ?? burn;
          return { ...base, ...(measured ? {} : { hasReading }), toolId:tool, providerName:shown, primary:measured ?? base.primary, secondary, burn,
            health:primary ? health : burn && health === 'no-data' ? 'ok' : health, source:'api' as const,
            fetchedAt: primary ? new Date().toISOString() : new Date(usage?.at ?? Date.now()).toISOString(),
            degraded: health === 'ok' ? undefined : reason === 'ok' ? note : `${note}；${coverage}`,
            burnNote: coverage };
        } } satisfies UsageProvider;
    });
  });
}
