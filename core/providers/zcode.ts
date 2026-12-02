import { queryFetch } from './transport.js';
// zcode provider（M4-3 升级）：Z Code 的 Coding Plan 有 5 小时 + 每周双额度，
// 与 Codex 的 rate_limits 同构。数据来自 BigModel / Z.ai 的 quota 接口：
//   GET {origin}/api/monitor/usage/quota/limit
// 凭据与基地址读取 ~/.zcode/v2/config.json 中已启用的 coding-plan provider；
// 密钥只留在进程内，不写日志、不进错误信息。
// 响应 limits 里 unit=3 & number=5 → 5 小时窗口，unit=6 → 每周窗口，
// percentage 为已用百分比（实测 825/2000 → 41）。
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { AgentSnapshot, ProbeResult, UsageProvider } from '../types.js';
import { createPlaceholderSnapshot } from '../snapshot.js';
import { createZcodeResetReader, readZcodeLogin } from './zcode-reset.js';
import {
  isZhipuAuthRejected,
  parseZhipuQuota,
  quotaFailureOf,
  zhipuQuotaUrl,
  type FetchLike,
  type QuotaMeters,
} from './coding-plan.js';

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);

export interface ZcodeProviderPaths {
  /** ~/.zcode/v2/config.json */
  configFile: string;
  credentialsFile?: string;
}

export function defaultZcodePaths(): ZcodeProviderPaths {
  return { configFile: join(homedir(), '.zcode', 'v2', 'config.json') };
}

export interface ZcodeQuotaConfig {
  apiKey: string;
  quotaUrl: string;
}

/** 只接受这两种额度接口域名；start-plan 的 zcode.z.ai 走的是另一套账务接口 */
const QUOTA_HOSTS = new Set(['open.bigmodel.cn', 'api.z.ai']);
const CODING_PLAN_IDS = ['builtin:bigmodel-coding-plan', 'builtin:zai-coding-plan'];

/** 从 Z Code 配置中解析可用的 coding-plan 凭据；找不到返回 null */
export function resolveZcodeQuotaConfig(config: unknown): ZcodeQuotaConfig | null {
  if (!isRec(config) || !isRec(config['provider'])) return null;
  const providers = Object.entries(config['provider']).filter((entry): entry is [string, Rec] => isRec(entry[1]));
  const ordered = providers.filter(([id]) => CODING_PLAN_IDS.includes(id));
  for (const [, provider] of ordered) {
    if (provider['enabled'] === false) continue;
    const options = isRec(provider['options']) ? provider['options'] : null;
    if (!options) continue;
    const apiKey = typeof options['apiKey'] === 'string' ? options['apiKey'].trim() : '';
    const baseUrl = typeof options['baseURL'] === 'string' ? options['baseURL'].trim() : '';
    if (!apiKey || !baseUrl) continue;
    let url: URL;
    try {
      url = new URL(baseUrl);
    } catch {
      continue;
    }
    if (!QUOTA_HOSTS.has(url.hostname) || url.protocol !== 'https:'
      || url.port || url.username || url.password) continue;
    const quotaUrl = zhipuQuotaUrl(baseUrl);
    if (!quotaUrl) continue;
    return { apiKey, quotaUrl };
  }
  return null;
}

export function readZcodeQuotaConfig(configFile: string): ZcodeQuotaConfig | null {
  try {
    return resolveZcodeQuotaConfig(JSON.parse(readFileSync(configFile, 'utf8')));
  } catch {
    return null;
  }
}

export type ZcodeMeters = QuotaMeters;

/** quota 响应 → 5 小时 / 每周双指标（与 Claude Code 的智谱通道共用解析） */
export function parseZcodeQuota(payload: unknown): ZcodeMeters | null {
  return parseZhipuQuota(payload);
}

export function createZcodeProvider(
  paths: ZcodeProviderPaths = defaultZcodePaths(),
  now: () => number = Date.now,
  fetchImpl: FetchLike = queryFetch,
): UsageProvider {
  const readReset = createZcodeResetReader(fetchImpl, now);
  return {
    id: 'zcode',
    label: 'Z Code',
    async probe(): Promise<ProbeResult> {
      if (readZcodeQuotaConfig(paths.configFile)) return { ok: true, credentialType: 'apikey' };
      return { ok: false, credentialType: 'none', health: 'no-data', reason: 'Z Code coding-plan 配置缺失' };
    },
    async read(signal?: AbortSignal): Promise<AgentSnapshot> {
      const config = readZcodeQuotaConfig(paths.configFile);
      // 401/403 映射锁定态（M4-4 凭据失效可见）；其余失败保持不可达
      const placeholder = (health: 'no-data' | 'unreachable' | 'auth-required', note?: string) => ({
        ...createPlaceholderSnapshot('zcode', 'Z Code', health, new Date(now()).toISOString()),
        ...(note ? { degraded: note } : {}),
      });
      if (!config) return placeholder('no-data');
      const family = new URL(config.quotaUrl).hostname === 'api.z.ai' ? 'zai' : 'bigmodel';
      const login = readZcodeLogin(paths.credentialsFile ?? join(dirname(paths.configFile), 'credentials.json'), family);
      const resetPending = readReset(login, signal);
      const quotaSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000);
      const withReset = async (snapshot: AgentSnapshot): Promise<AgentSnapshot> => {
        const resetStatus = await resetPending;
        return { ...snapshot, resetStatus,
          ...(resetStatus.health !== 'ok' ? { degraded: [snapshot.degraded, resetStatus.note].filter(Boolean).join('；') } : {}) };
      };
      try {
        const res = await fetchImpl(config.quotaUrl, {
          // 登录态可用时两路使用同一业务账户，避免 API Key 与重置卡属于不同账户。
          headers: { Authorization: login?.businessToken ?? config.apiKey, Accept: 'application/json' },
          method: 'GET', redirect: 'error', signal: quotaSignal,
        });
        if (!res.ok) {
          return withReset(quotaFailureOf(res.status) === 'auth'
            ? placeholder('auth-required', `额度接口返回 HTTP ${res.status}（凭据可能已失效）`)
            : placeholder('unreachable', `额度接口返回 HTTP ${res.status}`));
        }
        const payload: unknown = await res.json();
        // 智谱把认证失败放业务层（HTTP 200 + code 401/403），与 HTTP 状态码双路判定
        if (isZhipuAuthRejected(payload)) {
          return withReset(placeholder('auth-required', '额度接口拒绝访问（凭据可能已失效）'));
        }
        const meters = parseZcodeQuota(payload);
        if (!meters) return withReset(placeholder('no-data', '额度响应结构无法解析'));
        return withReset({
          id: 'zcode',
          name: 'Z Code',
          health: 'ok',
          primary: meters.primary,
          secondary: meters.secondary,
          burn: null,
          reset: null,
          fetchedAt: new Date(now()).toISOString(),
          source: 'api',
        });
      } catch {
        return withReset(placeholder('unreachable', '额度接口请求失败（网络错误）'));
      }
    },
  };
}
