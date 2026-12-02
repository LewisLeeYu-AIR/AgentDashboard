import { describe, expect, it } from 'vitest';
import { createProviders } from './index.js';

describe('createProviders 场景路由', () => {
  it('全局 AGENTDASH_SCENARIO=normal 时全部内置卡片走纯模拟模式且不追加本机工具探测器', async () => {
    const providers = createProviders({ AGENTDASH_SCENARIO: 'normal' });
    expect(providers.map((p) => p.id)).toEqual(['claude-code', 'codex', 'zcode', 'workbuddy']);
    const snaps = await Promise.all(providers.map((p) => p.read(new AbortController().signal)));
    expect(snaps.every((snap) => snap.source === 'mock' && snap.health === 'ok')).toBe(true);
  });

  it('全局 AGENTDASH_SCENARIO=auth 时全部回退模拟认证失效场景', async () => {
    const providers = createProviders({ AGENTDASH_SCENARIO: 'auth' });
    const snaps = await Promise.all(providers.map((p) => p.read(new AbortController().signal)));
    expect(snaps.every((snap) => snap.source === 'mock' && snap.health === 'auth-required')).toBe(true);
  });

  it('按 agent 指定场景时仅对应 agent 走 mock，同时保留 Antigravity 等真实适配器', async () => {
    const providers = createProviders({ AGENTDASH_SCENARIO: 'codex=stale' });
    expect(providers.some((p) => p.id === 'antigravity')).toBe(true);
    const codex = providers.find((p) => p.id === 'codex')!;
    const snap = await codex.read(new AbortController().signal);
    expect(snap.source).toBe('mock');
    expect(snap.health).toBe('ok');
  });
});
