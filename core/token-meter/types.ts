export const TOKEN_FIELDS = ['inputTokens', 'outputTokens', 'cachedInputTokens',
  'cacheWriteTokens', 'reasoningOutputTokens', 'totalTokens'] as const;
export type TokenField = typeof TOKEN_FIELDS[number];
export type TokenVector = Record<TokenField, number | null>;
export type Coverage = 'partial' | 'unknown' | 'warming';

export interface UsageScope {
  agentId: string;
  providerId: string;
  accountRef: string | null;
  planRef: string | null;
  modelId: string | null;
  reasoningEffort: string | null;
  serviceTier: string | null;
  /** 包含关系未确认的子会话单列，禁止与父会话合计。 */
  isolationKey: string | null;
}

export interface UsageObservation {
  observationId: string;
  scope: UsageScope;
  streamId: string;
  requestKey: string | null;
  responseKey: string | null;
  observedAt: string;
  basis: 'request' | 'cumulative';
  tokens: TokenVector;
  lastTokens: TokenVector | null;
  issues: string[];
  schemaVersion: string;
}

export interface TokenRange { from: string; to: string; timeZone: string }
export interface TokenSummary {
  scope: UsageScope;
  range: TokenRange;
  reported: TokenVector;
  method: 'reported' | 'counter-delta' | 'mixed';
  coverage: Coverage;
  records: number;
  unknownUsageRecords: number;
  issues: Array<{ code: string; count: number }>;
  daily: Array<{ date: string; tokens: number | null; coverage: Coverage }>;
  unallocatedTokens: number;
  calculatedQuota: null;
  estimatedTokens: null;
}
export interface TokenReport {
  summaries: TokenSummary[];
  range: TokenRange;
  coverage: Coverage;
  /** 仅本机已落盘日志，不能当成整个账户的账单。 */
  coverageLabel: string;
  syncedAt: string | null;
  issues: Array<{ code: string; count: number }>;
}
export interface TokenMeter {
  sync(options: { signal?: AbortSignal; budgetMs: number }): Promise<void>;
  query(scope: Partial<UsageScope>, range: TokenRange): Promise<TokenReport>;
}

export interface AdapterState {
  streamId?: string;
  providerId?: string;
  accountRef?: string | null;
  modelId?: string | null;
  reasoningEffort?: string | null;
  serviceTier?: string | null;
  isolationKey?: string | null;
}
export interface UsageAdapter {
  agentId: string;
  directories: string[];
  accepts(filename: string): boolean;
  parse(value: unknown, state: AdapterState): UsageObservation | null;
}
