import type { AgentSnapshot, Freshness } from '../../core/types';
import { QUOTA_TOOL_ID } from '../../core/quota-sources';
import { metricRatio, quotaTone, timeRatio } from './state';

export type PodStatusTone = 'ok' | 'warn' | 'danger' | 'muted';
export type PodStatusIcon = 'ok' | 'warn' | 'clock' | 'lock' | 'offline';

export interface PodStatus {
  key: string;
  label: string;
  labelEn: string;
  tone: PodStatusTone;
  icon: PodStatusIcon;
}

/**
 * 状态胶囊：把 provider 健康态、数据新鲜度与额度状态合并为一个面向用户的结论。
 * 优先级：健康态 > 新鲜度 > 额度。
 *
 * 配色语义（与底部图例一致）：
 * - 绿 = 正常
 * - 琥珀 = 余量不足 / 消耗偏快（需要关注）
 * - 灰 = 数据陈旧 / 无数据
 * - 红 = 认证失效 / 不可达（需要人工介入）
 */
export function podStatus(agent: AgentSnapshot, freshness: Freshness, now: number): PodStatus {
  if (agent.health === 'auth-required') {
    return { key: 'auth', label: agent.toolId === QUOTA_TOOL_ID ? '凭据异常' : '需登录', labelEn: 'AUTH REQUIRED', tone: 'danger', icon: 'lock' };
  }
  if (agent.health === 'unreachable') {
    return { key: 'offline', label: '离线', labelEn: 'OFFLINE', tone: 'danger', icon: 'offline' };
  }
  if (agent.health === 'no-data') {
    return { key: 'no-data', label: '无数据', labelEn: 'NO DATA', tone: 'muted', icon: 'clock' };
  }
  // 过期（数值已隐藏）比陈旧更严重：与详情页、指示灯的用词保持一致，不都叫「陈旧」
  if (freshness === 'expired') {
    return { key: 'expired', label: '数据过期', labelEn: 'EXPIRED', tone: 'muted', icon: 'clock' };
  }
  if (freshness === 'stale') {
    return { key: 'stale', label: '数据陈旧', labelEn: 'STALE DATA', tone: 'muted', icon: 'clock' };
  }
  const time = agent.primary.kind === 'ratio' ? timeRatio(agent.primary, now) : null;
  const tone = quotaTone(agent.primary, time);
  if (tone === 'danger') {
    return { key: 'low-quota', label: '余量不足', labelEn: 'LOW QUOTA', tone: 'warn', icon: 'warn' };
  }
  if (tone === 'warning') {
    return { key: 'over-pace', label: '消耗偏快', labelEn: 'OVER PACE', tone: 'warn', icon: 'warn' };
  }
  return { key: 'normal', label: '正常', labelEn: 'NORMAL', tone: 'ok', icon: 'ok' };
}

/** 身份强调色：按各 agent 官网/图标取的品牌色，只用于装饰位，不承载语义。 */
export type AgentAccent = 'claude' | 'codex' | 'zcode' | 'workbuddy' | 'deepseek' | 'hermes' | 'antigravity';

export function agentAccent(agentId: string): AgentAccent {
  if (agentId === 'antigravity') return 'antigravity';
  if (agentId.includes('codex')) return 'codex';
  if (agentId.includes('zcode') || agentId.includes('z-code')) return 'zcode';
  if (agentId.includes('workbuddy')) return 'workbuddy';
  if (agentId.startsWith('hermes:')) return 'hermes';
  if (agentId.startsWith('deepseek-harness:')) return 'deepseek';
  return 'claude'; // claude-code 及未知 agent 默认用 Claude 品牌橙
}

/** 图表配色：沿用额度三态，不用新色。 */
export function usageTone(agent: AgentSnapshot, now: number): 'normal' | 'warning' | 'danger' {
  const ratio = metricRatio(agent.primary);
  if (ratio === null) return 'normal';
  const time = agent.primary.kind === 'ratio' ? timeRatio(agent.primary, now) : null;
  return quotaTone(agent.primary, time) ?? 'normal';
}

export function fullDateTime(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
