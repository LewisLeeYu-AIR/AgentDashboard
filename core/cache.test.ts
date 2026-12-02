import { describe, expect, it } from 'vitest';
import { SnapshotCache } from './cache.js';
import type { SnapshotSet } from './types.js';

const set = (at: string): SnapshotSet => ({
  agents: [],
  fetchedAt: at,
  errors: [],
});

describe('SnapshotCache（TTL + 单飞 + stale-while-revalidate）', () => {
  it('设置失效后立即重新取数，旧的在途结果不能覆盖新口径', async () => {
    let finishOld!: (value: SnapshotSet) => void;
    const seen: boolean[] = [];
    const cache = new SnapshotCache({
      ttlMs: () => 60_000,
      load: async (force) => {
        seen.push(force);
        if (seen.length === 1) return new Promise((resolve) => { finishOld = resolve; });
        return set('new-period');
      },
    });
    const old = cache.get();
    cache.invalidate();
    expect((await cache.get()).fetchedAt).toBe('new-period');
    finishOld(set('old-period'));
    await old;
    expect(cache.peek()?.fetchedAt).toBe('new-period');
    expect(seen).toEqual([false, true]);
  });

  it('TTL 内不重复取数', async () => {
    let loads = 0;
    const cache = new SnapshotCache({ ttlMs: () => 60_000, load: async () => { loads += 1; return set('a'); } });
    await cache.get();
    await cache.get();
    expect(loads).toBe(1);
  });

  it('并发请求合并为一次取数（单飞）', async () => {
    let loads = 0;
    const cache = new SnapshotCache({
      ttlMs: () => 60_000,
      load: () => new Promise((res) => setTimeout(() => { loads += 1; res(set('a')); }, 20)),
    });
    const [x, y, z] = await Promise.all([cache.get(), cache.get(), cache.get()]);
    expect(loads).toBe(1);
    expect(x).toBe(y);
    expect(y).toBe(z);
  });

  it('force 绕过 TTL（手动刷新）', async () => {
    let loads = 0;
    const cache = new SnapshotCache({ ttlMs: () => 60_000, load: async () => { loads += 1; return set(`n${loads}`); } });
    await cache.get();
    const fresh = await cache.get(true);
    expect(loads).toBe(2);
    expect(fresh.fetchedAt).toBe('n2');
  });

  it('把 force 原样传给 loader，供 core 绕过 provider 退避', async () => {
    const seen: boolean[] = [];
    const cache = new SnapshotCache({
      ttlMs: () => 60_000,
      load: async (force) => { seen.push(force); return set('x'); },
    });
    await cache.get();
    await cache.get(true);
    expect(seen).toEqual([false, true]);
  });

  it('过期旧值立即返回，后台刷新供下一次使用', async () => {
    let loads = 0;
    const cache = new SnapshotCache({
      ttlMs: () => 10,
      load: () => new Promise((res) => setTimeout(() => { loads += 1; res(set(`n${loads}`)); }, 20)),
    });
    await cache.get(); // n1
    await new Promise((r) => setTimeout(r, 30)); // 过期
    const stale = await cache.get(); // 立即返回 n1，同时后台加载 n2
    expect(stale.fetchedAt).toBe('n1');
    await new Promise((r) => setTimeout(r, 40)); // 等后台完成
    expect(cache.peek()?.fetchedAt).toBe('n2');
    expect(loads).toBe(2);
  });
});
