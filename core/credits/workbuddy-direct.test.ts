import { afterEach, describe, expect, it, vi } from 'vitest';
import { hasWorkbuddyCredentials, readWorkbuddyDirect } from './workbuddy-direct.js';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('WorkBuddy 直连读取', () => {
  it('支持 Cookie 与 Token 认证（自动补全 Bearer 且不重复拼接）', async () => {
    vi.stubEnv('WORKBUDDY_COOKIE', '');
    vi.stubEnv('WORKBUDDY_TOKEN', '');
    expect(hasWorkbuddyCredentials()).toBe(false);

    vi.stubEnv('WORKBUDDY_COOKIE', 'sid=cookie-val');
    vi.stubEnv('WORKBUDDY_TOKEN', 'tok-val');
    expect(hasWorkbuddyCredentials()).toBe(true);

    const seenHeaders: Record<string, string>[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      seenHeaders.push((init?.headers ?? {}) as Record<string, string>);
      if (String(url).endsWith('checkin-activity-status')) {
        return new Response(JSON.stringify({ code: 0, data: { active: true, today_checked_in: true, daily_credit: 20 } }), { status: 200 });
      }
      return new Response(JSON.stringify({
        data: {
          Packages: [
            { PackageCode: 'base', CycleUsedCapacity: 100.5, CycleTotalCapacity: 500, CycleRemainCapacity: 399.5 },
            { PackageCode: 'bonus', CycleUsedCapacity: '49.5', CycleTotalCapacity: '200', CycleRemainCapacity: '150.5' },
          ],
          TotalCredits: 550,
        },
      }), { status: 200 });
    }));

    const result = await readWorkbuddyDirect(new AbortController().signal);
    expect(result.used).toBeCloseTo(150);
    expect(result.total).toBeCloseTo(700);
    expect(result.remaining).toBe(550);
    expect(result.reward).toEqual({ amount: 20, claimed: true });
    expect(seenHeaders[0]).toMatchObject({ Cookie: 'sid=cookie-val', Authorization: 'Bearer tok-val' });

    // 已有 Bearer 前缀时不重复拼接
    vi.stubEnv('WORKBUDDY_COOKIE', '');
    vi.stubEnv('WORKBUDDY_TOKEN', 'Bearer already-prefixed');
    seenHeaders.length = 0;
    await readWorkbuddyDirect(new AbortController().signal);
    expect(seenHeaders[0]?.Authorization).toBe('Bearer already-prefixed');
  });

  it('缺少 TotalCredits 时回退 CycleRemainCapacity 求和，签到接口异常不影响主读数', async () => {
    vi.stubEnv('WORKBUDDY_TOKEN', 'tok-fallback');
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).endsWith('checkin-activity-status')) return new Response('boom', { status: 500 });
      return new Response(JSON.stringify({
        data: {
          Packages: [
            { PackageCode: 'p1', CycleUsedCapacity: 10, CycleTotalCapacity: 100, CycleRemainCapacity: 90 },
            { PackageCode: 'p2', CycleUsedCapacity: 5, CycleTotalCapacity: 50, CycleRemainCapacity: 45 },
          ],
        },
      }), { status: 200 });
    }));

    const result = await readWorkbuddyDirect(new AbortController().signal);
    expect(result).toMatchObject({ used: 15, total: 150, remaining: 135, reward: undefined });
  });

  it('拒绝空套餐、非法数值以及透传 HTTP 状态码', async () => {
    vi.stubEnv('WORKBUDDY_TOKEN', 'tok-err');
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).endsWith('checkin-activity-status')) return new Response(JSON.stringify({ code: 0, data: { active: false } }), { status: 200 });
      return new Response(JSON.stringify({ data: { Packages: [] } }), { status: 200 });
    }));
    await expect(readWorkbuddyDirect(new AbortController().signal)).rejects.toThrow('缺少套餐字段');

    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).endsWith('checkin-activity-status')) return new Response(JSON.stringify({ code: 0 }), { status: 200 });
      return new Response(JSON.stringify({
        data: { Packages: [{ PackageCode: 'bad', CycleUsedCapacity: -5, CycleTotalCapacity: 100 }] },
      }), { status: 200 });
    }));
    await expect(readWorkbuddyDirect(new AbortController().signal)).rejects.toThrow('字段无效');

    vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 503 })));
    await expect(readWorkbuddyDirect(new AbortController().signal)).rejects.toMatchObject({ status: 503 });
  });
});
