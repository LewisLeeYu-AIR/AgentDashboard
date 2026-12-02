import { describe, expect, it } from 'vitest';
import { ProviderBackoff, BackoffRegistry } from './backoff.js';

describe('ProviderBackoff（1/2/5/15 分钟，封顶 15，成功复位）', () => {
  it('按序列推进', () => {
    let now = 1_000_000;
    const b = new ProviderBackoff(() => now);

    b.recordFailure();
    expect(b.isBlocked()).toBe(true);
    expect(b.blockedFor()).toBe(60_000);

    now += 61_000; // 第一次退避解除
    expect(b.isBlocked()).toBe(false);

    b.recordFailure();
    expect(b.blockedFor()).toBe(2 * 60_000);
    now += 121_000;

    b.recordFailure();
    expect(b.blockedFor()).toBe(5 * 60_000);
    now += 301_000;

    b.recordFailure();
    expect(b.blockedFor()).toBe(15 * 60_000);
    now += 15 * 60_000;

    b.recordFailure(); // 第五次仍 15 分钟（封顶）
    expect(b.blockedFor()).toBe(15 * 60_000);
  });

  it('任一次成功即复位', () => {
    let now = 0;
    const b = new ProviderBackoff(() => now);
    b.recordFailure();
    b.recordFailure();
    b.recordSuccess();
    expect(b.isBlocked()).toBe(false);
    now += 1_000;
    b.recordFailure();
    expect(b.blockedFor()).toBe(60_000); // 从头开始序列
  });
});

describe('BackoffRegistry', () => {
  it('各 provider 独立', () => {
    const r = new BackoffRegistry(() => 0);
    r.recordFailure('a');
    expect(r.isBlocked('a')).toBe(true);
    expect(r.isBlocked('b')).toBe(false);
    expect(r.allBlocked(['a', 'b'])).toBe(false);
    expect(r.allBlocked(['a'])).toBe(true);
    expect(r.allBlocked([])).toBe(false);
  });
});
