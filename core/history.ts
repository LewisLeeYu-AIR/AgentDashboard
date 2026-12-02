import { existsSync, readFileSync } from 'node:fs';
import { writeFileAtomic } from './config.js';
import { isHistorySet, isMetric } from './guards.js';
import { WORKBUDDY_CREDIT_HISTORY_DAYS } from './credits/types.js';
import type { HistoryPoint, HistorySet, SnapshotSet } from './types.js';

const DAY_MS = 86_400_000;
const retentionDays = (id: string) => id === 'workbuddy' ? WORKBUDDY_CREDIT_HISTORY_DAYS : 7;
const maxPoints = (id: string) => retentionDays(id) * 24 * 60 + 1;
const minute = (iso: string): number => Math.floor(Date.parse(iso) / 60_000);

/** 只保存实际成功读数；没有请求时不采集，不补齐缺失时间。 */
export class SnapshotHistory {
  private readonly points = new Map<string, HistoryPoint[]>();
  private error: string | null = null;
  private writeBlocked = false;

  constructor(private readonly path: string | null, private readonly now: () => number = Date.now) {
    if (!path || !existsSync(path)) return;
    try {
      const saved: unknown = JSON.parse(readFileSync(path, 'utf8'));
      if (!isHistorySet(saved)) throw new Error('invalid history');
      for (const agent of saved.agents) this.points.set(agent.agentId, agent.points);
      this.prune();
    } catch {
      this.error = '历史文件无法读取，当前记录仅保留在内存';
      this.writeBlocked = true;
    }
  }

  record(snapshot: SnapshotSet): void {
    const now = this.now();
    let changed = this.prune();
    for (const agent of snapshot.agents) {
      const at = Date.parse(agent.fetchedAt);
      if (agent.health !== 'ok' || agent.hasReading === false || agent.source === 'mock' || !isMetric(agent.primary) || !Number.isFinite(at)
        || at < now - retentionDays(agent.id) * DAY_MS || at > now) continue;
      const points = this.points.get(agent.id) ?? [];
      const existing = points.find((point) => minute(point.fetchedAt) === minute(agent.fetchedAt));
      if (existing && Date.parse(existing.fetchedAt) > at) continue;
      const tokenPeriod = agent.primary.unit === 'token'
        ? agent.primary.kind === 'counter' ? agent.primary.period : agent.burn?.period ?? null
        : null;
      const point: HistoryPoint = {
        fetchedAt: agent.fetchedAt, primary: structuredClone(agent.primary), source: agent.source, tokenPeriod,
        ...(agent.quotaGroups ? { quotaGroups: structuredClone(agent.quotaGroups) } : {}),
        ...(agent.creditUsage ? { creditUsage: structuredClone(agent.creditUsage) } : {}),
      };
      // 同一份日志可按新口径重新统计：数据时间不变，指标或口径变化仍须更新。
      if (existing && JSON.stringify(existing) === JSON.stringify(point)) continue;
      this.points.set(agent.id, [...points.filter((item) => item !== existing), point]
        .sort((a, b) => Date.parse(a.fetchedAt) - Date.parse(b.fetchedAt)).slice(-maxPoints(agent.id)));
      changed = true;
    }
    if (!changed || this.writeBlocked || !this.path) return;
    try {
      writeFileAtomic(this.path, JSON.stringify({ ...this.read(), error: null }));
      this.error = null;
    } catch {
      this.error = '历史记录保存失败，当前记录仅保留在内存';
    }
  }

  read(): HistorySet {
    this.prune();
    return {
      agents: [...this.points].map(([agentId, points]) => ({ agentId, points })),
      fetchedAt: new Date(this.now()).toISOString(), error: this.error,
    };
  }

  forget(agentId: string): void {
    this.points.delete(agentId);
  }

  private prune(): boolean {
    const now = this.now();
    let changed = false;
    for (const [id, points] of this.points) {
      const kept = points.filter((point) => {
        const at = Date.parse(point.fetchedAt);
        return at >= now - retentionDays(id) * DAY_MS && at <= now;
      }).sort((a, b) => Date.parse(a.fetchedAt) - Date.parse(b.fetchedAt)).slice(-maxPoints(id));
      if (kept.length !== points.length) changed = true;
      if (kept.length) this.points.set(id, kept);
      else this.points.delete(id);
    }
    return changed;
  }
}
