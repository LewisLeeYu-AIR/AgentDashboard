// mock provider（M1-4）：三家样例 + 场景切换，供视觉与契约联调。
// 场景通过环境变量指定（重启 core 生效）：
//   AGENTDASH_SCENARIO=normal|stale|auth|unreachable|no-data|expired
//   或按 agent 指定：AGENTDASH_SCENARIO=claude-code=auth,codex=normal
// stale / expired 不改 health：新鲜度由 renderer 按 fetchedAt 推导（docs/02 §3）。
import type { AgentSnapshot, Metric, ProbeResult, UsageProvider } from '../types.js';

export type MockScenario = 'normal' | 'stale' | 'auth' | 'unreachable' | 'no-data' | 'expired';

const SCENARIOS: readonly MockScenario[] = [
  'normal', 'stale', 'auth', 'unreachable', 'no-data', 'expired',
];

export const MOCK_AGENT_IDS = ['claude-code', 'codex', 'zcode', 'workbuddy'] as const;

export function parseMockScenarios(raw: string | undefined): {
  fallback: MockScenario;
  global: MockScenario | null;
  perAgent: Map<string, MockScenario>;
} {
  const out = { fallback: 'normal' as MockScenario, global: null as MockScenario | null, perAgent: new Map<string, MockScenario>() };
  if (!raw) return out;
  for (const token of raw.split(',')) {
    const eq = token.indexOf('=');
    const value = (eq >= 0 ? token.slice(eq + 1) : token).trim();
    if (!(SCENARIOS as readonly string[]).includes(value)) continue;
    if (eq >= 0) out.perAgent.set(token.slice(0, eq).trim(), value as MockScenario);
    else {
      out.fallback = value as MockScenario;
      out.global = value as MockScenario;
    }
  }
  return out;
}

/** 结构占位指标：health 非 ok 时不展示数字，ratio 0 只是姿态不是读数 */
function placeholderMetric(): Metric {
  return {
    kind: 'ratio',
    ratio: 0,
    remaining: null,
    limit: null,
    unit: 'pct',
    resetsAt: null,
    window: { kind: 'fiveHour', durationMs: null, startsAt: null },
  };
}

/** 本地时区最近一个周一 00:00，用于 mock 的"本周"口径 */
function startOfWeekIso(now: number): string {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.toISOString();
}

function normalSnapshot(id: string, now: number): AgentSnapshot {
  const iso = (ms: number) => new Date(ms).toISOString();
  if (id === 'claude-code') {
    return {
      id, name: 'Claude Code', health: 'ok', source: 'mock', fetchedAt: iso(now),
      primary: {
        kind: 'ratio', ratio: 0.72, remaining: null, limit: null, unit: 'pct',
        resetsAt: iso(now + 50 * 60_000),
        window: { kind: 'fiveHour', durationMs: 18_000_000, startsAt: iso(now - 250 * 60_000) },
      },
      secondary: {
        kind: 'ratio', ratio: 0.55, remaining: 55, limit: 100, unit: 'msg',
        resetsAt: iso(now + 3 * 86_400_000),
        window: { kind: 'weekly', durationMs: 604_800_000, startsAt: null },
      },
      burn: {
        kind: 'counter', value: 42_100, unit: 'token', period: 'window',
        periodStart: iso(now - 250 * 60_000),
      },
      reset: { count: 2, usable: true, expiresAt: iso(now + 5 * 86_400_000) },
    };
  }
  if (id === 'codex') {
    return {
      id, name: 'Codex', health: 'ok', source: 'mock', fetchedAt: iso(now),
      primary: {
        kind: 'ratio', ratio: 0.41, remaining: 41, limit: 100, unit: 'msg',
        resetsAt: iso(now + 160 * 60_000),
        window: { kind: 'fiveHour', durationMs: 18_000_000, startsAt: iso(now - 140 * 60_000) },
      },
      secondary: {
        kind: 'ratio', ratio: 0.63, remaining: null, limit: null, unit: 'pct',
        resetsAt: iso(now + 3 * 86_400_000),
        window: { kind: 'weekly', durationMs: 604_800_000, startsAt: null },
      },
      burn: {
        kind: 'counter', value: 8_300, unit: 'token', period: 'day',
        periodStart: null, // 口径起点缺失 → LCD 显示「—」的样例
      },
      reset: { count: 0, usable: false, expiresAt: null },
    };
  }
  if (id === 'workbuddy') {
    return {
      id, name: 'WorkBuddy', health: 'ok', source: 'mock', fetchedAt: iso(now),
      primary: { kind: 'absolute', value: 128.6, unit: 'point', threshold: 300 },
      secondary: null, burn: null, reset: null,
      degraded: '演示积分，不代表实际账户额度',
    };
  }
  return {
    id, name: 'Z Code', health: 'ok', source: 'mock', fetchedAt: iso(now),
    primary: { kind: 'absolute', value: 12.4, unit: 'usd', threshold: 5 },
    secondary: null,
    burn: {
      kind: 'counter', value: 126_000, unit: 'token', period: 'week',
      periodStart: startOfWeekIso(now),
    },
    reset: null,
  };
}

export function buildMockSnapshot(id: string, scenario: MockScenario, now = Date.now()): AgentSnapshot {
  const base = normalSnapshot(id, now);
  switch (scenario) {
    case 'stale':
      return { ...base, fetchedAt: new Date(now - 10 * 60_000).toISOString() };
    case 'expired':
      return { ...base, fetchedAt: new Date(now - 75 * 60_000).toISOString() };
    case 'auth':
    case 'no-data':
      return {
        ...base,
        health: scenario === 'auth' ? 'auth-required' : scenario,
        primary: placeholderMetric(),
        secondary: null,
        burn: null,
        reset: null,
      };
    case 'unreachable':
      // 保留最后已知值，让 UI 能显示「离线 + 最后位置」（docs/03 §6.2）
      return {
        ...base,
        health: 'unreachable',
        fetchedAt: new Date(now - 5 * 60_000).toISOString(),
      };
    default:
      return base;
  }
}

export function createMockProviders(env: NodeJS.ProcessEnv = process.env): UsageProvider[] {
  const { fallback, perAgent } = parseMockScenarios(env['AGENTDASH_SCENARIO']);
  return MOCK_AGENT_IDS.map((id): UsageProvider => {
    const scenario = perAgent.get(id) ?? fallback;
    return {
      id,
      label: buildMockSnapshot(id, scenario).name,
      async probe(): Promise<ProbeResult> {
        return { ok: true, credentialType: 'none', reason: 'mock provider' };
      },
      async read(_signal: AbortSignal): Promise<AgentSnapshot> {
        return buildMockSnapshot(id, perAgent.get(id) ?? fallback);
      },
    };
  });
}
