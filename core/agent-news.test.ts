import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentNewsService, newsEndpoint, newsQueries, selectNews } from './agent-news.js';
import { LAUNCH_TOOLS, type LaunchTool } from './agent-launch-contract.js';

const now = Date.UTC(2026, 10, 23, 12);
function article(id: string, title: string, age = 1000) {
  return { title, summary: title + '。更多详情。', links: { aihot: 'https://aihot.news/items/' + id },
    publishedAt: new Date(now - age).toISOString() };
}
describe('公司动态', () => {
  it.each(Object.entries(LAUNCH_TOOLS))('%s 采用产品报道', (tool, name) => {
    const items = selectNews(tool as LaunchTool, [{ items: [article('a', name + ' 更新')] }], now);
    expect(items[0]?.summary).toBe(name + ' 更新。');
  });
  it('过滤时间与无关报道，产品优先，跨搜索去重', () => {
    const direct = article('direct', 'Codex 发布更新', 7 * 86400000);
    const latest = article('latest', 'OpenAI 发布报告');
    const result = selectNews('codex', [{ items: [direct, article('old', 'Codex 旧版本', 7 * 86400000 + 1)] },
      { items: [article('unrelated', '其他厂商报道'), direct, latest] }], now);
    expect(result.map(item => item.url)).toEqual([direct.links.aihot, latest.links.aihot]);
    expect(() => selectNews('codex', [{ items: [] }, {}], now)).toThrow();
  });
  it('Antigravity 同步检索并采用 Gemini 与谷歌相关动态', () => {
    expect(newsQueries('antigravity')).toEqual(['Antigravity', 'Google', 'Gemini', '谷歌']);
    const gemini = article('gemini', 'Gemini 新版本发布', 2000);
    const googleZh = article('google-zh', '谷歌推出新 AI 工具', 1000);
    const result = selectNews('antigravity', [{ items: [] }, { items: [] }, { items: [gemini] }, { items: [googleZh] }], now);
    expect(result.map(item => item.url)).toEqual([googleZh.links.aihot, gemini.links.aihot]);
  });
  it('只合并同一工具的在途查询，重启后保留上次成功结果，空结果可覆盖缓存', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'news-test-'));
    try {
      const row = selectNews('codex', [{ items: [article('a', 'Codex 更新')] }], now);
      const load = vi.fn(async () => row);
      const service = new AgentNewsService(dir, load);
      const [first, second] = await Promise.all([service.refresh('codex'), service.refresh('codex')]);
      expect(load).toHaveBeenCalledTimes(1);
      expect(first).toEqual(second);
      const restarted = new AgentNewsService(dir, load);
      load.mockRejectedValueOnce(new Error('offline'));
      expect(await restarted.refresh('codex')).toEqual({ ...first, status: 'unavailable' });
      expect(restarted.cached('hermes').syncedAt).toBeNull();
      load.mockResolvedValueOnce([]);
      expect((await restarted.refresh('codex')).items).toEqual([]);
      expect(restarted.cached('codex').items).toEqual([]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('未配置 AGENTDASH_NEWS_MCP_URL 时默认关闭且零外联，仅接受纯 https 地址', async () => {
    expect(newsEndpoint({})).toBeNull();
    expect(newsEndpoint({ AGENTDASH_NEWS_MCP_URL: 'http://aihot.news/api/mcp' })).toBeNull();
    expect(newsEndpoint({ AGENTDASH_NEWS_MCP_URL: 'https://user:pass@aihot.news/api/mcp' })).toBeNull();
    expect(newsEndpoint({ AGENTDASH_NEWS_MCP_URL: 'https://aihot.news/api/mcp' })).toBe('https://aihot.news/api/mcp');
    const dir = mkdtempSync(join(tmpdir(), 'news-disabled-'));
    try {
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);
      const service = new AgentNewsService(dir, undefined, null);
      expect(service.enabled).toBe(false);
      expect(service.cached('codex')).toEqual({ items: [], syncedAt: null, status: 'disabled' });
      expect(await service.refresh('codex')).toEqual({ items: [], syncedAt: null, status: 'disabled' });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
