// TTL + 单飞缓存（docs/02 §6）
// - 缓存未过期：直接返回，不触发取数
// - 并发请求合并为一次（单飞）
// - 过期但有旧值：先返回旧值（renderer 可按 fetchedAt 标注年龄），同时后台刷新
// - 磁盘持久化 last-known.json：进程重启后无需空表启动
import { readFileSync } from 'node:fs';
import type { SnapshotSet } from './types.js';
import { isSnapshotSet } from './guards.js';
import { writeFileAtomic } from './config.js';

export interface CacheOptions {
  /** TTL 由当前设置决定（热更新：改刷新间隔立即生效） */
  ttlMs: () => number;
  /** force=true 表示手动刷新：core 侧可据此绕过 provider 退避 */
  load: (force: boolean) => Promise<SnapshotSet>;
  persistPath?: string;
  shouldPersistAgent?: (id: string) => boolean;
}

export class SnapshotCache {
  private value: SnapshotSet | null = null;
  private at = 0;
  private inflight: Promise<SnapshotSet> | null = null;
  private generation = 0;
  private forceNext = false;

  constructor(private readonly opts: CacheOptions) {
    if (opts.persistPath) {
      const saved = loadLastKnown(opts.persistPath);
      this.value = saved && this.persistable(saved);
    }
  }

  /** force = true 绕过 TTL（手动刷新）；否则遵循 stale-while-revalidate */
  async get(force = false): Promise<SnapshotSet> {
    if (this.inflight) return this.inflight;
    if (!force && this.value !== null && Date.now() - this.at < this.opts.ttlMs()) {
      return this.value;
    }
    if (!force && this.value !== null) {
      // 旧值先回，后台刷新；下一次轮询拿到新值
      void this.loadAndWait(false).catch(() => {
        // 后台刷新失败：保留旧值，等待下一次轮询重试
      });
      return this.value;
    }
    return this.loadAndWait(force);
  }

  /** 当前缓存值（可能为 null），不触发取数 */
  peek(): SnapshotSet | null {
    return this.value;
  }

  /** 口径修改后清除旧值；迟到的旧请求不再写缓存，下次读取绕过退避。 */
  invalidate(forceProviders = true): void {
    this.generation += 1;
    this.value = null;
    this.at = 0;
    this.inflight = null;
    this.forceNext = forceProviders;
  }

  /** 后台到期检查：绕过整份快照 TTL，但仍遵守各 provider 的周期与退避。 */
  revalidate(): Promise<SnapshotSet> {
    return this.inflight ?? this.loadAndWait(false);
  }

  private loadAndWait(force: boolean): Promise<SnapshotSet> {
    const generation = this.generation;
    const shouldForce = force || this.forceNext;
    this.forceNext = false;
    const pending = this.opts
      .load(shouldForce)
      .then((v) => {
        if (generation === this.generation) {
          this.value = v;
          this.at = Date.now();
          this.persist(v);
        }
        return v;
      })
      .finally(() => {
        if (this.inflight === pending) this.inflight = null;
      });
    this.inflight = pending;
    return pending;
  }

  private persist(v: SnapshotSet): void {
    if (!this.opts.persistPath) return;
    try {
      writeFileAtomic(this.opts.persistPath, `${JSON.stringify(this.persistable(v))}\n`);
    } catch {
      // 磁盘持久化失败不影响内存缓存
    }
  }

  private persistable(value: SnapshotSet): SnapshotSet {
    const keep = this.opts.shouldPersistAgent;
    return keep ? { ...value, agents: value.agents.filter((agent) => keep(agent.id)),
      errors: value.errors.filter((error) => keep(error.agentId)) } : value;
  }
}

function loadLastKnown(path: string): SnapshotSet | null {
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    return isSnapshotSet(raw) ? { ...raw, agents: raw.agents.filter(a => a.id !== 'qoder'), errors: raw.errors.filter(e => e.agentId !== 'qoder') } : null;
  } catch {
    return null;
  }
}
