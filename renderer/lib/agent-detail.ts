import type { AgentSnapshot, RatioMetric } from '../../core/types';
import { QUOTA_TOOL_ID } from '../../core/quota-sources';
import { durationParts } from './format';
import { getFreshness, shouldShowValues } from './state';
import { podStatus, type PodStatusTone } from './status';

export const UNKNOWN_DETAIL = '—';

export function detailTimestamp(value: string | null | undefined): string | null {
  return value && Number.isFinite(Date.parse(value)) ? value : null;
}

export function detailEligibility(agent: AgentSnapshot, now: number) {
  const reset = agent.reset;
  if (!reset?.expiresAt) return reset;
  // Codex only reports the earliest expiry. Once it passes, the remaining total needs a fresh read.
  return Date.parse(reset.expiresAt) > now ? reset : null;
}

export function detailDuration(milliseconds: number): string {
  if (milliseconds < 60_000) return milliseconds === 0 ? '刚刚' : '不足 1 分钟';
  const units = { d: '天', h: '小时', m: '分钟' } as const;
  return durationParts(milliseconds).filter(({ value }) => Number(value) > 0)
    .map(({ value, unit }) => `${Number(value)} ${units[unit as keyof typeof units]}`).join(' ');
}

export function detailSource(agent: AgentSnapshot): string {
  if (agent.source === 'mock') return '演示数据';
  if (agent.id === 'antigravity' && agent.source === 'api') return 'Antigravity CLI · /usage';
  if (agent.toolId === QUOTA_TOOL_ID) return agent.providerName ?? '自定义额度来源';
  if (agent.toolId && agent.primary.kind === 'counter') return '本机记录';
  if (agent.id === 'workbuddy' && /^本机(?:累计|记录|未找到)/.test(agent.degraded ?? '')) return '本机记录';
  if (agent.id === 'workbuddy' && agent.degraded?.startsWith('MCP ·')) return 'MCP';
  return agent.source === 'manual' ? '手动来源' : '自动采集';
}

export function presentDetailStatus(agent: AgentSnapshot, now: number, removed: boolean) {
  const timestamp = detailTimestamp(agent.fetchedAt);
  const freshness = timestamp ? getFreshness(agent, now) : 'expired';
  const demo = agent.source === 'mock';
  const readable = !removed && shouldShowValues(agent.health, freshness);
  const detailReadable = readable && agent.health === 'ok';
  const pod = podStatus(agent, freshness, now);
  let status: { label: string; tone: PodStatusTone } = pod;
  if (removed) status = { label: '已从快照移除', tone: 'muted' };
  else if (demo) status = { label: 'DEMO · 演示', tone: 'muted' };
  else if (agent.providerName === '未配置') status = { label: '待配置', tone: 'muted' };
  else if (agent.health === 'ok' && freshness === 'expired') status = { label: '数据过期', tone: 'danger' };
  else if (agent.health === 'ok' && freshness === 'stale') status = { label: '数据陈旧', tone: 'warn' };
  else if (detailReadable && agent.primary.kind === 'ratio' && agent.primary.ratio === 0) {
    status = { label: '额度耗尽', tone: 'danger' };
  } else if (detailReadable && agent.primary.kind === 'absolute' && ['cny', 'usd'].includes(agent.primary.unit) && agent.primary.value === 0) {
    status = { label: '余额为零', tone: 'danger' };
  }
  return { ...status, freshness, demo, detailReadable, timestamp };
}

export function detailWindowLabel(metric: RatioMetric): string {
  switch (metric.window.kind) {
    case 'fiveHour': return metric.window.durationMs === 18_000_000 ? '5 小时窗口' : '窗口周期未确认';
    case 'weekly': return (metric.window.durationMs ?? 0) > 0 ? '每周窗口' : '窗口周期未确认';
    case 'monthly': return '每月窗口';
    case 'custom': return metric.window.durationMs === 86_400_000 ? '每日窗口' : '窗口周期未确认';
  }
}

const knownNotes = [
  '未找到 Antigravity CLI（agy）', '请更新 Antigravity CLI 以读取额度', 'Antigravity 未返回可读额度',
  '请使用当前 Google 账号登录 Antigravity CLI', 'Antigravity 额度查询失败或超时',
  '额度接口拒绝访问（凭据可能已失效），已回退本地数据',
  '额度接口不可达或响应异常，已回退本地数据',
  '额度接口拒绝访问（凭据可能已失效）',
  '额度响应结构无法解析', '额度接口请求失败（网络错误）',
  '未找到对应服务商凭据', '服务商额度查询失败', '服务商查询失败',
  '此服务商账户余额暂不支持查询', '请在 DeepSeek Harness 重新登录',
  'Hermes 本地数据库暂不可用', '本地数据库缺少用量字段，无法统计本机 Token',
  '本机暂无可归属该服务商的用量记录', '仅本机已记录 Token，不含其他设备',
  '重置次数需在 Zcode 登录对应 Coding Plan 账户',
  '重置次数响应无效或登录态已失效，请在 Zcode 核查登录',
  '重置次数查询超时或网络不可达',
  '未配置 MCP 积分服务', '凭据失效', '连接失败',
  '历史记录暂不可用', 'Token 记录暂不可用',
  '额度接口未返回有效的 JSON', '额度接口查询失败，请检查地址和网络',
  '额度接口拒绝了凭据', '凭据环境变量缺失或格式无效，请检查启动 AgentDashboard 的环境',
  '响应未提供有效的剩余额度，请检查接口或字段映射', 'New API 拒绝了访问令牌或用户 ID',
  'Sub2API 的 API Key 已到期', 'Sub2API 的 API Key 无效', '此 Sub2API 套餐没有额度上限',
];

/** Return authored descriptions only. Provider text can contain arbitrary account or authentication data. */
export function detailNote(note: string | null | undefined): string | null {
  const message = note?.trim();
  if (!message) return null;
  if (message.startsWith('本机未找到可统计的积分记录')) return '本机暂无可统计的积分记录。';
  if (message.startsWith('本机累计') || message.includes('显示本机记录')) {
    return message.includes('MCP 读取失败') ? '本机记录 · MCP 积分读取失败，已回退本机。' : '本机记录 · 覆盖范围限于本机。';
  }
  if (message.startsWith('MCP 读取失败')) return 'MCP 积分读取失败。';
  if (message.startsWith('MCP 服务「')) return 'MCP 积分服务配置不可用。';
  if (message.startsWith('MCP ·')) return 'MCP · 积分来自已配置的服务。';
  if (message.startsWith('官方剩余积分')) return '套餐余额由服务商提供。';
  const status = /^额度接口返回 HTTP ([1-5]\d{2})\b/.exec(message);
  if (status) return `额度接口返回 HTTP ${status[1]}`;
  return knownNotes.find((known) => message.startsWith(known)) ?? null;
}

const providerErrors: Record<string, string> = {
  'provider-timeout': '数据读取超时。',
  'provider-auth-required': '凭据失效，请重新登录对应服务。',
  'provider-unreachable': '数据源暂时不可达。',
  'provider-no-data': '数据源暂未返回有效读数。',
  'provider-degraded': '数据源返回部分读数，部分维度暂不可用。',
};

export function detailError(code: string, message: string): string {
  return detailNote(message) ?? (Object.hasOwn(providerErrors, code) ? providerErrors[code] : '读取数据时遇到异常，请刷新后重试。');
}

export function detailLabel(label: string | undefined): string | undefined {
  if (!label || /@|https?:\/\/|\b(?:bearer|basic)\s+|(?:token|cookie|authorization|密钥|令牌|账号|账户)\s*[:=：]|\bsk-[\w-]{8,}/i.test(label)) {
    return undefined;
  }
  return label;
}
