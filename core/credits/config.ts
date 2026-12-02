// 积分通道配置（docs/05 补充）：两份文件，后出现者覆盖前出现者——
//   2. config.json 的 credits 字段        只能经 PUT /api/settings 修改
// 仅保存连接方式与工具名，不保存任何凭据明文。
import { readFileSync } from 'node:fs';
import type { AppSettings } from '../types.js';
import { isSafeMcpHttpUrl } from './mcp-client.js';
import type { CreditBinding, CreditAgentId, CreditsConfig, McpFile, McpServerConfig } from './types.js';

type Rec = Record<string, unknown>;

const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStringMap = (v: unknown): v is Record<string, string> =>
  (v === undefined || (isRec(v) && Object.values(v).every((x) => typeof x === 'string')));

function normalizeServer(value: unknown): McpServerConfig | null {
  if (!isRec(value)) return null;
  const type = value['type'];
  if (type === 'http' || type === 'sse') {
    if (typeof value['url'] !== 'string' || !isSafeMcpHttpUrl(value['url'])) return null;
    const headers = isStringMap(value['headers']) ? value['headers'] as Record<string, string> : undefined;
    return { type: 'http', url: value['url'], ...(headers ? { headers } : {}) };
  }
  const command = typeof value['command'] === 'string' ? [value['command'].trim()] : value['command'];
  if (!Array.isArray(command) || command.length === 0 || !command.every((c) => typeof c === 'string' && c)) {
    return null;
  }
  const args = Array.isArray(value['args'])
    ? value['args'].map(String) : value['args'] === undefined ? undefined : null;
  if (args === null) return null;
  const env = isStringMap(value['env']) ? value['env'] as Record<string, string> : undefined;
  return { command: command as string[], ...(args ? { args } : {}), ...(env ? { env } : {}) };
}

/** 宽松解析 mcp.json：坏条目单独丢弃，不拖垮整份配置 */
export function parseMcpFile(raw: unknown): Record<string, McpServerConfig> {
  if (!isRec(raw) || !isRec(raw['mcpServers'])) return {};
  const out: Record<string, McpServerConfig> = {};
  for (const [name, value] of Object.entries(raw['mcpServers'])) {
    const server = normalizeServer(value);
    if (server) out[name] = server;
  }
  return out;
}

export function readMcpFile(path: string | null): Record<string, McpServerConfig> {
  if (!path) return {};
  try {
    return parseMcpFile(JSON.parse(readFileSync(path, 'utf8')));
  } catch {
    return {};
  }
}

/** 仅允许原样保留纯 ${VAR} / $VAR（含可选 Bearer 前缀）引用，手写明文值统一脱敏后再返回给 HTTP 界面 */
const SAFE_TEMPLATE_VALUE = /^(?:(?:Bearer|Token)\s+)?(?:\$\{[A-Za-z_][A-Za-z0-9_]*\}|\$[A-Za-z_][A-Za-z0-9_]*)$/;

function redactStringMap(map: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!map) return undefined;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(map)) {
    out[key] = SAFE_TEMPLATE_VALUE.test(value.trim()) ? value : '[REDACTED]';
  }
  return out;
}

export function redactMcpServers(servers: Record<string, McpServerConfig>): Record<string, McpServerConfig> {
  const out: Record<string, McpServerConfig> = {};
  for (const [name, server] of Object.entries(servers)) {
    if (server.type === 'http') {
      const headers = redactStringMap(server.headers);
      out[name] = { type: 'http', url: server.url, ...(headers ? { headers } : {}) };
    } else {
      const env = redactStringMap(server.env);
      out[name] = {
        command: [...server.command],
        ...(server.args ? { args: [...server.args] } : {}),
        ...(env ? { env } : {}),
      };
    }
  }
  return out;
}

function parseBinding(value: unknown): CreditBinding | null {
  if (!isRec(value)) return null;
  if (typeof value['server'] !== 'string' || !value['server'].trim()) return null;
  if (value['tool'] !== undefined && typeof value['tool'] !== 'string') return null;
  if (value['args'] !== undefined && !isRec(value['args'])) return null;
  return {
    server: value['server'].trim(),
    ...(typeof value['tool'] === 'string' && value['tool'].trim() ? { tool: value['tool'].trim() } : {}),
    ...(isRec(value['args']) ? { args: value['args'] } : {}),
  };
}

export function parseCreditsConfig(raw: unknown): CreditsConfig {
  if (!isRec(raw)) return {};
  const refreshIntervals: CreditsConfig['refreshIntervals'] = {};
  if (isRec(raw['refreshIntervals'])) {
    for (const id of ['workbuddy'] as const) {
      const interval = raw['refreshIntervals'][id];
      if (interval === 18000 || interval === 86400) refreshIntervals[id] = interval;
    }
  }
  return {
    ...(Object.keys(refreshIntervals).length ? { refreshIntervals } : {}),
    ...(parseBinding(raw['workbuddy']) ? { workbuddy: parseBinding(raw['workbuddy'])! } : {}),
    ...(typeof raw['localFallback'] === 'boolean' ? { localFallback: raw['localFallback'] } : {}),
  };
}

export interface ResolvedCredits {
  servers: Record<string, McpServerConfig>;
  config: CreditsConfig;
}

export function resolveCredits(settings: AppSettings, mcpPath: string | null): ResolvedCredits {
  return { servers: readMcpFile(mcpPath), config: settings.credits ?? {} };
}

export function bindingFor(id: CreditAgentId, credits: CreditsConfig): CreditBinding | null {
  return credits[id] ?? null;
}
