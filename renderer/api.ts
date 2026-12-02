import { isAgentSnapshot, isAppSettings, isHistorySet, isMcpServer, isSnapshotSet } from '../core/guards';
import type { QuotaSource } from '../core/quota-sources';
import type { AppSettings, HistorySet, McpServerConfig, RuntimeInfo, SnapshotSet } from '../core/types';
import { isTokenReport } from '../core/token-meter/presentation';
import type { TokenReport } from '../core/token-meter/types';
import { isLaunchMode, type LaunchMode, type LaunchTool } from '../core/agent-launch-contract';
import { isAgentNews } from '../core/agent-news-contract';

export function getAgentNews(tool: LaunchTool, cached: boolean, signal: AbortSignal) {
  return request('/api/agent-news?toolId=' + tool + (cached ? '&cached=1' : ''), isAgentNews, { signal, cache: 'no-store' });
}

function isRuntimeInfo(value: unknown): value is RuntimeInfo {
  if (typeof value !== 'object' || value === null) return false;
  const runtime = value as Record<string, unknown>;
  return typeof runtime['instanceId'] === 'string'
    && typeof runtime['startedAt'] === 'string'
    && !Number.isNaN(Date.parse(runtime['startedAt']))
    && typeof runtime['port'] === 'number';
}

async function request<T>(path: string, guard: (value: unknown) => value is T, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message = typeof body === 'object' && body !== null && 'error' in body
      ? String((body as { error: unknown }).error)
      : `HTTP ${response.status}`;
    throw new Error(message);
  }
  if (!guard(body)) throw new Error('core 返回的数据不符合契约');
  return body;
}

export function getSnapshot(): Promise<SnapshotSet> {
  return request('/api/snapshot', isSnapshotSet);
}

export function getHistory(): Promise<HistorySet> {
  return request('/api/history', isHistorySet);
}

export function getTokens(period = 'last-7-days', agent?: string, signal?: AbortSignal): Promise<TokenReport> {
  const params = new URLSearchParams({ period });
  if (agent) params.set('agent', agent);
  return request(`/api/tokens?${params}`, isTokenReport, { signal });
}

export function refreshSnapshot(): Promise<SnapshotSet> {
  return request('/api/refresh', isSnapshotSet, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
}

export function launchAgent(toolId: LaunchTool): Promise<{ mode: LaunchMode }> {
  return request('/api/agents/launch', (value): value is { mode: LaunchMode } =>
    typeof value === 'object' && value !== null && 'mode' in value && isLaunchMode(value.mode), {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ toolId }),
  });
}

export function getRuntime(): Promise<RuntimeInfo> {
  return request('/api/runtime', isRuntimeInfo);
}

export function getSettings(): Promise<AppSettings> {
  return request('/api/settings', isAppSettings);
}

export function putSettings(settings: AppSettings): Promise<AppSettings> {
  return request('/api/settings', isAppSettings, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(settings),
  });
}

export function testQuotaSource(source: QuotaSource) {
  return request('/api/quota-sources/test', isAgentSnapshot, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(source),
  });
}

// ── 积分 MCP 服务 ────────────────────────────────────────────────────────

export type McpServerMap = Record<string, McpServerConfig>;

export interface McpProbeServer {
  server: string;
  label: string;
  health: 'ok' | 'unreachable';
  tools: Array<{ name: string; description?: string }>;
  note?: string;
}

const isMcpServerMap = (v: unknown): v is McpServerMap =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Object.values(v).every(isMcpServer);

const isProbeResponse = (v: unknown): v is { servers: McpProbeServer[] } =>
  typeof v === 'object' && v !== null && Array.isArray((v as { servers?: unknown }).servers);

export function getMcpServers(): Promise<McpServerMap> {
  return request('/api/credits/mcp', isMcpServerMap);
}

/** 只读探测：启动服务并列出工具，不调用任何工具 */
export async function probeMcpServers(servers: string[]): Promise<McpProbeServer[]> {
  const body = await request<{ servers: McpProbeServer[] }>('/api/credits/mcp/probe', isProbeResponse, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ servers }),
  });
  return body.servers;
}

/** 将已加载的 MCP 服务配置序列化为只读展示文本 */
export function serializeMcpServers(servers: McpServerMap): string {
  return JSON.stringify({ mcpServers: servers }, null, 2);
}
