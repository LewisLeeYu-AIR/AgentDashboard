import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LAUNCH_TOOLS, type LaunchTool } from './agent-launch-contract.js';
import { isAgentNews, isNewsItem, type AgentNews, type NewsItem } from './agent-news-contract.js';
import { writeFileAtomic } from './config.js';
import { openMcpSession } from './credits/mcp-client.js';

/** 资讯源默认关闭：仅在显式配置 https 端点后才发起外部请求，且可指向任意兼容 aihot_search 的 MCP 服务 */
export function newsEndpoint(env: NodeJS.ProcessEnv = process.env): string | null {
  const value = env['AGENTDASH_NEWS_MCP_URL']?.trim() ?? '';
  if (!value || value.length > 1024 || /[\s\\]/.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

const companies: Record<LaunchTool, string> = {
  codex: 'OpenAI', 'claude-code': 'Anthropic', hermes: 'Nous Research',
  'deepseek-harness': 'DeepSeek', zcode: '智谱', workbuddy: '腾讯', antigravity: 'Google',
};
const aliases: Partial<Record<LaunchTool, RegExp>> = {
  zcode: /智谱|Z\.ai\b/i, workbuddy: /腾讯|Tencent/i, 'deepseek-harness': /DeepSeek|深度求索/i,
  antigravity: /Google|DeepMind|谷歌|Gemini/i,
};
const extraQueries: Partial<Record<LaunchTool, readonly string[]>> = {
  antigravity: ['Gemini', '谷歌'],
};
export function newsQueries(tool: LaunchTool): string[] {
  return [LAUNCH_TOOLS[tool], companies[tool], ...(extraQueries[tool] ?? [])];
}
const week = 7 * 24 * 60 * 60 * 1000;
interface SourceItem {
  title?: string;
  summary?: string;
  links?: { aihot?: string; original?: string };
  publishedAt?: string;
}
export function selectNews(tool: LaunchTool, responses: unknown[], now: number): NewsItem[] {
  const candidates = [];
  const product = LAUNCH_TOOLS[tool].replace(/\s/g, '').toLowerCase();
  for (const result of responses) {
    if (!result || typeof result !== 'object' || !('items' in result) || !Array.isArray(result.items)) {
      throw new Error('AIHOT 搜索结果格式异常');
    }
    for (const raw of result.items as SourceItem[]) {
      if (typeof raw?.title !== 'string' || !raw.title.trim()) throw new Error('AIHOT 报道缺少标题');
      const title = raw.title.trim();
      const summary = typeof raw.summary === 'string' ? raw.summary.trim() : '';
      const text = [title, summary].join(' ').toLowerCase();
      const direct = text.replace(/\s/g, '').includes(product);
      if (!direct && !text.includes(companies[tool].toLowerCase()) && !aliases[tool]?.test(text)) continue;
      const sentence = summary.match(/^[\s\S]*?[。！？]/)?.[0];
      const item = { summary: sentence && sentence.length <= 80 ? sentence : title,
        url: raw.links?.aihot, publishedAt: raw.publishedAt };
      if (!isNewsItem(item)) throw new Error('AIHOT 报道字段异常');
      const published = Date.parse(item.publishedAt);
      if (published < now - week || published > now) continue;
      candidates.push({ item, direct, published, title: title.replace(/[\s\p{P}]/gu, '').toLowerCase(), original: raw.links?.original });
    }
  }
  candidates.sort((a,b) => Number(b.direct) - Number(a.direct) || b.published - a.published);
  const seen = new Set<string>();
  const items: NewsItem[] = [];
  for (const candidate of candidates) {
    const keys = [candidate.item.url, candidate.original, candidate.title, candidate.item.summary].filter((s): s is string => !!s);
    if (keys.some(key => seen.has(key))) continue;
    keys.forEach(key => seen.add(key));
    items.push(candidate.item);
    if (items.length === 2) break;
  }
  return items;
}

/** 未配置资讯源时返回禁用态；配置后向该端点发起 MCP 查询 */
async function fetchNews(tool: LaunchTool, endpoint: string): Promise<NewsItem[]> {
  const session = await openMcpSession({ type: 'http', url: endpoint });
  try {
    await session.listTools();
    const results = await Promise.all(newsQueries(tool).map(q =>
      session.callTool('aihot_search', { q, window: '7d', limit: 30 })));
    return selectNews(tool, results.map(r => r.value), Date.now());
  } finally { session.close(); }
}

const disabled: AgentNews = { items: [], syncedAt: null, status: 'disabled' };

export class AgentNewsService {
  private pending = new Map<LaunchTool, Promise<AgentNews>>();
  private readonly loader: ((tool: LaunchTool) => Promise<NewsItem[]>) | null;
  constructor(private dir: string, load?: (tool: LaunchTool) => Promise<NewsItem[]>,
    endpoint: string | null = newsEndpoint()) {
    // 注入自定义加载器（如单测）时直接启用；默认仅在显式配置 AGENTDASH_NEWS_MCP_URL 后才联网。
    this.loader = load ?? (endpoint ? (tool) => fetchNews(tool, endpoint) : null);
  }
  get enabled(): boolean { return this.loader !== null; }
  private file(tool: LaunchTool) { return join(this.dir, 'news-' + tool + '.json'); }
  cached(tool: LaunchTool): AgentNews {
    if (!this.loader) return disabled;
    try {
      const data: unknown = JSON.parse(readFileSync(this.file(tool), 'utf8'));
      if (isAgentNews(data) && data.status !== 'disabled') return { ...data, status: 'cached' };
    } catch { /* 首次使用或缓存损坏时重新查询 */ }
    return { items: [], syncedAt: null, status: 'cached' };
  }
  refresh(tool: LaunchTool): Promise<AgentNews> {
    if (!this.loader) return Promise.resolve(disabled);
    const existing = this.pending.get(tool);
    if (existing) return existing;
    const loader = this.loader;
    const task = loader(tool).then(items => {
      const result: AgentNews = { items, syncedAt: new Date().toISOString(), status: 'updated' };
      writeFileAtomic(this.file(tool), JSON.stringify(result));
      return result;
    }).catch((): AgentNews => ({ ...this.cached(tool), status: 'unavailable' }))
      .finally(() => this.pending.delete(tool));
    this.pending.set(tool, task);
    return task;
  }
}
