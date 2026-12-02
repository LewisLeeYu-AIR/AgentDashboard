import type { CreditsConfig, CreditUsageReading, WorkbuddyDailyReward } from './credits/types.js';
import type { QuotaSource } from './quota-sources.js';
import type { AntigravityQuotaGroup } from './antigravity-quota.js';

export type {
  CreditsConfig, CreditBinding, McpServerConfig, CreditThreshold, CreditPeriod,
} from './credits/types.js';

export type Unit = 'msg' | 'pct' | 'usd' | 'cny' | 'token' | 'point';
export type WindowKind = 'fiveHour' | 'weekly' | 'monthly' | 'custom';

export interface WindowMeta {
  kind: WindowKind;
  durationMs: number | null;
  startsAt: string | null;
}

export interface RatioMetric {
  kind: 'ratio';
  ratio: number;
  remaining: number | null;
  limit: number | null;
  unit: Unit;
  resetsAt: string | null;
  window: WindowMeta;
}

export interface AbsoluteMetric {
  kind: 'absolute';
  value: number;
  unit: Unit;
  threshold: number | null;
}

export interface CounterMetric {
  kind: 'counter';
  value: number;
  unit: 'token';
  period: 'window' | 'day' | 'week';
  periodStart: string | null;
}

export type Metric = RatioMetric | AbsoluteMetric | CounterMetric;

export interface ResetEligibility {
  count: number;
  usable: boolean;
  expiresAt: string | null;
}

export type Health = 'ok' | 'auth-required' | 'unreachable' | 'no-data';
export type Freshness = 'fresh' | 'stale' | 'expired';

/** Zcode 官方状态查询；每张卡保留到期时间，两类权益分别计数。 */
export interface ResetStatus {
  health: Health;
  fiveHourExpiresAt: string[] | null;
  weeklyExpiresAt: string[] | null;
  fetchedAt: string;
  note?: string;
}

export interface AgentSnapshot {
  quotaGroups?: AntigravityQuotaGroup[];
  id: string;
  toolId?: string;
  providerName?: string;
  name: string;
  health: Health;
  /** 当前指标只是结构占位，未曾取得有效读数。 */
  hasReading?: false;
  /** 数据源部分可用时的降级原因。 */
  degraded?: string;
  primary: Metric;
  secondary: Metric | null;
  burn: CounterMetric | null;
  /** 本机计量的来源和覆盖说明，不代表完整账户账单。 */
  burnNote?: string;
  reset: ResetEligibility | null;
  resetStatus?: ResetStatus;
  fetchedAt: string;
  source: 'api' | 'manual' | 'mock';
  /** 积分查询周期，用于显示数据年龄；其他 provider 不设置。 */
  refreshIntervalSec?: 18000 | 86400;
  creditUsage?: CreditUsageReading;
  workbuddyDailyReward?: WorkbuddyDailyReward & { checkedAt: string };
}

export interface SnapshotSet {
  agents: AgentSnapshot[];
  fetchedAt: string;
  errors: Array<{ agentId: string; code: string; message: string }>;
}

export interface HistoryPoint {
  quotaGroups?: AntigravityQuotaGroup[];
  fetchedAt: string;
  primary: Metric;
  source: 'api' | 'manual';
  /** Token 主指标的统计口径，用于避免不同口径连线 */
  tokenPeriod: CounterMetric['period'] | null;
  creditUsage?: CreditUsageReading;
}

export interface HistorySet {
  agents: Array<{ agentId: string; points: HistoryPoint[] }>;
  fetchedAt: string;
  error: string | null;
}

// ── Provider 接口（docs/02 §4）───────────────────────────────────────────

export interface ProbeResult {
  ok: boolean;
  credentialType: 'oauth' | 'apikey' | 'none' | 'unknown';
  /** ok=false 时的健康态；未指定时按 no-data 处理 */
  health?: Exclude<Health, 'ok'>;
  reason?: string;
}

export interface ProviderReadOptions {
  tokenCounterPeriod?: TokenCounterPeriod;
}

export interface UsageProvider {
  /** Process-local credential generation; never serialized. */
  cacheScope?: string;
  id: string;
  label: string;
  probe(): Promise<ProbeResult>;
  read(signal: AbortSignal, options?: ProviderReadOptions): Promise<AgentSnapshot>;
}

// ── 设置（docs/02 §8 设置项清单，由 core 独占落盘）───────────────────────

export type StartupMode = 'tray' | 'manual';
export type DisplayMode = 'window' | 'browser';
export type TokenCounterPeriod = 'auto' | 'window' | 'day' | 'week';

export interface AppSettings {
  startupMode: StartupMode;
  autostart: boolean;
  displayMode: DisplayMode;
  alwaysOnTop: boolean;
  closeAction?: 'ask' | 'tray' | 'quit';
  refreshIntervalSec: 30 | 60 | 120;
  /** 每个余额型 agent 的"该充值了"参考线；积分型 agent 用作已用积分的满量程 */
  balanceThresholds: Record<string, number | null>;
  tokenCounterPeriod: TokenCounterPeriod;
  /** 积分读取：MCP 服务绑定；缺省视为未配置（见 core/credits） */
  credits?: CreditsConfig;
  quotaSources?: QuotaSource[];
}

// ── runtime.json（core 启动信息，供壳与冷启动自检读取）──────────────────

export interface RuntimeInfo {
  instanceId: string;
  startedAt: string;
  port: number;
}

// ── 手动录入通道（docs/02 §4.2，manual.json 的条目结构）─────────────────

export interface ManualEntry {
  primary: Metric;
  secondary?: Metric | null;
  burn?: CounterMetric | null;
  reset?: ResetEligibility | null;
  updatedAt: string;
}
