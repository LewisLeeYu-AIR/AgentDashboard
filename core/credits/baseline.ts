// 积分基线（%APPDATA%/AgentDashboard/credits.json）
// 本机日志只给「累计消耗」，要得到「本期已用」必须扣掉本轮开始之前的量：
//   - 首次使用：以此刻的累计值作为基线
//   - 周期滚动（阈值周期换了轮）：同样以累计值重新作为基线
//   - 日志里的累计值回落（工具清空或换设备）：取回落后的值作新基线
// 本文件只存数字与时间戳，不存任何账户或内容。
import { existsSync, readFileSync } from 'node:fs';
import type { CreditAgentId } from './types.js';

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);

export interface CreditBaseline {
  /** 'install' = 首次使用；'cycle' = 周期滚动 */
  kind: 'install' | 'cycle';
  /** 基线值：此刻日志中的累计消耗 */
  value: number;
  /** 基线坐标：日志给出 since 时用它，否则用记录时间 */
  at: string;
  /** 该基线生效的周期起点（periodWindow 的 from）；未设阈值时为 null */
  windowFrom: string | null;
  /** 产生基线时的周期长度，用于判断本期是否已经结束 */
  windowMs: number | null;
}

/** 时钟容差：新窗口起点距本期结束不足这么久时，视为还没真正换轮 */
export const CYCLE_GRACE_MS = 6 * 3_600_000;

export function parseBaselines(raw: unknown): Partial<Record<CreditAgentId, CreditBaseline>> {
  if (!isRec(raw)) return {};
  const out: Partial<Record<CreditAgentId, CreditBaseline>> = {};
  for (const id of ['workbuddy'] as const) {
    const b = raw[id];
    if (!isRec(b)) continue;
    if (typeof b['value'] !== 'number' || !Number.isFinite(b['value']) || b['value'] < 0) continue;
    if (typeof b['at'] !== 'string' || Number.isNaN(Date.parse(b['at']))) continue;
    const kind = b['kind'] === 'cycle' ? 'cycle' : 'install';
    out[id] = {
      kind,
      value: b['value'],
      at: b['at'],
      windowFrom: typeof b['windowFrom'] === 'string' ? b['windowFrom'] : null,
      windowMs: typeof b['windowMs'] === 'number' && b['windowMs'] > 0 ? b['windowMs'] : null,
    };
  }
  return out;
}

export class BaselineStore {
  private baselines: Partial<Record<CreditAgentId, CreditBaseline>> = {};

  constructor(
    private readonly path: string,
    private readonly persist: (path: string, text: string) => void,
    private readonly now: () => number = Date.now,
  ) {
    if (!existsSync(path)) return;
    try {
      this.baselines = parseBaselines(JSON.parse(readFileSync(path, 'utf8')));
    } catch {
      this.baselines = {};
    }
  }

  get(id: CreditAgentId): CreditBaseline | null {
    return this.baselines[id] ?? null;
  }

  set(id: CreditAgentId, baseline: CreditBaseline): void {
    const prev = this.baselines[id];
    if (prev && prev.kind === baseline.kind && prev.value === baseline.value && prev.at === baseline.at
      && prev.windowFrom === baseline.windowFrom && prev.windowMs === baseline.windowMs) return;
    this.baselines[id] = baseline;
    try {
      this.persist(this.path, `${JSON.stringify(this.baselines, null, 2)}\n`);
    } catch {
      // 写盘失败不阻断读数：内部仍持有内存基线
    }
  }

}

/** 判断是否需要换基线：首次使用、计数回落、启用周期、本期已结束 */
export function rollBaseline(
  baseline: CreditBaseline | null,
  cumulative: number,
  window: { from: string; to: string } | null,
  now: number,
): CreditBaseline | null {
  const at = new Date(now).toISOString();
  const next = (kind: CreditBaseline['kind']): CreditBaseline => ({
    kind,
    value: cumulative,
    at,
    windowFrom: window?.from ?? null,
    windowMs: window ? Date.parse(window.to) - Date.parse(window.from) : null,
  });

  if (!baseline) return next('install');
  if (cumulative < baseline.value) return next(baseline.kind);
  if (!window) return baseline;
  if (baseline.windowFrom === window.from) return baseline;

  if (baseline.windowFrom === null) return next('cycle');
  // 周期起点变了（换轮、或用户改了周期设置）就重建基线。
  // 几十毫秒内的抖动不算：以秒为单位比较，等价于 1s 容差。
  const sameWindow = Math.floor(Date.parse(window.from) / 1000) === Math.floor(Date.parse(baseline.windowFrom) / 1000);
  return sameWindow ? baseline : next('cycle');
}

/** 本期已用 = max(0, 当前累计 - 基线值)；日志比基线新才会增长 */
export function usedSinceBaseline(baseline: CreditBaseline, cumulative: number): number {
  return Math.max(0, cumulative - baseline.value);
}
