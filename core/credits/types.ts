/** 自定义 MCP 服务连接配置。stdio 与 http 二选一。 */
export type McpServerConfig =
  | {
    type?: 'stdio';
    /** 例如 ["npx", "-y", "@scope/server"] 或 ["python", "server.py"] */
    command: string[];
    args?: string[];
    /** 只传入配置里显式列出的变量；值支持 ${VAR} 引用本机环境变量 */
    env?: Record<string, string>;
  }
  | {
    type: 'http';
    url: string;
    headers?: Record<string, string>;
  };

/** 单个 agent 的积分读取方式 */
export interface CreditBinding {
  /** 引用 mcp.json 中的服务名 */
  server: string;
  /** 工具名；省略时按候选名单选择，再退回唯一的额度型工具 */
  tool?: string;
  /** 工具入参（不含 tool/agent 参数） */
  args?: Record<string, unknown>;
}

export interface McpFile {
  mcpServers: Record<string, McpServerConfig>;
}

export interface CreditsConfig {
  workbuddy?: CreditBinding;
  /** 两家的查询间隔分别设置；缺省为 5 小时，与积分统计周期无关。 */
  refreshIntervals?: Partial<Record<CreditAgentId, CreditRefreshInterval>>;
  /** 积分阈值与滚动周期；缺省时阈值取 balanceThresholds、不滚动 */
  creditThresholds?: Record<string, CreditThreshold>;
  /**
   * 是否启用本机日志兜底（只读已用积分，不推断剩余，不编造上限）。
   * 默认 true；关闭后没有 MCP 绑定的积分卡显示「无数据」。
   */
  localFallback?: boolean;
}

/** 积分阈值的滚动周期：本期已用与满量程都按它切。 */
export type CreditPeriod = 'day' | 'week' | 'month' | 'custom';

export interface CreditThreshold {
  /** 本期积分满量程 */
  value: number;
  period: CreditPeriod;
  /** 仅 period=custom 时使用：每多少天滚动一次，1–365 */
  days?: number;
}

export const CREDIT_AGENT_IDS = ['workbuddy'] as const;
export const WORKBUDDY_CREDIT_HISTORY_DAYS = 90;

export interface CreditUsageReading {
  used: number;
  source: 'provider' | 'local';
  /** 匿名主体和计数口径，用于隔离账户、数据源与统计周期。 */
  scope: string;
  counter: string;
}

export interface WorkbuddyDailyReward {
  amount: number;
  claimed: boolean;
}
export type CreditAgentId = typeof CREDIT_AGENT_IDS[number];
export type CreditRefreshInterval = 18000 | 86400;
export const DEFAULT_CREDIT_REFRESH_SEC: CreditRefreshInterval = 18000;

export const CREDIT_AGENT_LABELS: Record<CreditAgentId, string> = {
  workbuddy: 'WorkBuddy',
};
