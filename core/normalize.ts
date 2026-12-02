// 归一化规则（docs/02 §5）
// 1. 比例优先 2. 禁止跨 agent 聚合 3. 越界钳制并写 errors 4. 缺失不估算
// 5. 健康态与数值分离 6. 窗口不完整不画时间弧 7. 健康与新鲜度分离
import type { AgentSnapshot, RatioMetric, SnapshotSet } from './types.js';
import { createPlaceholderSnapshot } from './snapshot.js';

export type SnapshotError = SnapshotSet['errors'][number];

/**
 * 把比例钳制到 [0,1]，并报告是否发生了钳制（不静默修正）。
 * 非有限值（NaN/Infinity）不是读数：返回 null，由调用方按无数据处理，不钳成 0。
 */
export function clampRatio(ratio: number): { ratio: number | null; clamped: boolean } {
  if (!Number.isFinite(ratio)) return { ratio: null, clamped: false };
  if (ratio < 0) return { ratio: 0, clamped: true };
  if (ratio > 1) return { ratio: 1, clamped: true };
  return { ratio, clamped: false };
}

/** 拿不到显式 ratio 时，用 remaining/limit 计算；分母缺失或为 0 时返回 null（不编造） */
export function ratioFromRemaining(remaining: number | null, limit: number | null): number | null {
  if (remaining === null || limit === null || limit <= 0) return null;
  return remaining / limit;
}

/** 比例非有限时返回 null 并写 errors；越界只钳制 */
function clampMetric(metric: RatioMetric, agentId: string, slot: string, errors: SnapshotError[]): RatioMetric | null {
  const { ratio, clamped } = clampRatio(metric.ratio);
  if (ratio === null) {
    errors.push({ agentId, code: 'ratio-invalid', message: `${slot} ratio ${metric.ratio} is not a finite number` });
    return null;
  }
  if (clamped) {
    errors.push({
      agentId,
      code: 'ratio-clamped',
      message: `${slot} ratio ${metric.ratio} clamped to ${ratio}`,
    });
  }
  return { ...metric, ratio };
}

/** 对单个快照应用归一化：只钳制比例，不估算任何缺失字段 */
export function normalizeSnapshot(snapshot: AgentSnapshot): {
  snapshot: AgentSnapshot;
  errors: SnapshotError[];
} {
  const errors: SnapshotError[] = [];
  const primary = snapshot.primary.kind === 'ratio'
    ? clampMetric(snapshot.primary, snapshot.id, 'primary', errors)
    : snapshot.primary;
  const secondary = snapshot.secondary?.kind === 'ratio'
    ? clampMetric(snapshot.secondary, snapshot.id, 'secondary', errors)
    : snapshot.secondary;
  // 主指标比例无效 = 没有读数：降为 no-data 并隐藏数值，占位的 0 不能显示成「额度耗尽」
  if (primary === null) {
    return {
      snapshot: {
        ...snapshot, health: 'no-data', hasReading: false,
        primary: createPlaceholderSnapshot(snapshot.id, snapshot.name, 'no-data', snapshot.fetchedAt).primary,
        secondary: null,
      },
      errors,
    };
  }
  return { snapshot: { ...snapshot, primary, secondary }, errors };
}

// ── token 三口径分桶（docs/01 §附录 A：消耗口径可切）────────────────────

export interface TokenRecord {
  /** 消息 id：jsonl 中同一消息可能多次出现，按此去重后再累加 */
  id: string;
  at: string;
  tokens: number;
}

/**
 * 按消息 id 去重：同 id 保留最后出现的一条。
 * Claude jsonl 的同 id assistant 行是流式分段，usage 逐行累计递增、末行是终值
 * （M0-4 实测 743 条多行消息：132 递增 / 611 相等 / 0 减少），取首现会低估。
 */
export function dedupeTokenRecords(records: readonly TokenRecord[]): TokenRecord[] {
  const byId = new Map<string, TokenRecord>();
  for (const r of records) {
    byId.set(r.id, r); // 后出现覆盖先出现
  }
  return [...byId.values()];
}

/** 本地时区的当日 00:00 */
export function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** 本地时区最近一个周一 00:00（"本周"按日历周计） */
export function startOfWeek(ms: number): number {
  const d = new Date(startOfDay(ms));
  const dow = (d.getDay() + 6) % 7; // 周一=0
  d.setDate(d.getDate() - dow);
  return d.getTime();
}

/**
 * 汇总 sinceMs 之后的 token 消耗（先去重再累加）。
 * sinceMs 为 null 时返回 null：区间起点缺失则显示「—」，不从日志首条倒推。
 */
export function bucketTokens(
  records: readonly TokenRecord[],
  sinceMs: number | null,
): { value: number; periodStart: string | null } | null {
  if (sinceMs === null) return null;
  const deduped = dedupeTokenRecords(records);
  let value = 0;
  for (const r of deduped) {
    const at = Date.parse(r.at);
    if (!Number.isNaN(at) && at >= sinceMs) value += r.tokens;
  }
  return { value, periodStart: new Date(sinceMs).toISOString() };
}
