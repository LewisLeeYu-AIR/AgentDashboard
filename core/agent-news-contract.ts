export interface NewsItem {
  summary: string;
  publishedAt: string;
  url: string;
}
export interface AgentNews {
  items: NewsItem[];
  syncedAt: string | null;
  status: 'cached' | 'updated' | 'unavailable' | 'disabled';
}
export function isNewsItem(value: unknown): value is NewsItem {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<NewsItem>;
  return typeof item.summary === 'string' && !!item.summary.trim()
    && typeof item.publishedAt === 'string' && Number.isFinite(Date.parse(item.publishedAt))
    && typeof item.url === 'string' && /^https:\/\/aihot\.news\/items\/[a-z\d_-]+$/i.test(item.url);
}
export function isAgentNews(value: unknown): value is AgentNews {
  if (!value || typeof value !== 'object') return false;
  const news = value as Partial<AgentNews>;
  return Array.isArray(news.items) && news.items.length <= 2 && news.items.every(isNewsItem)
    && (news.syncedAt === null || (typeof news.syncedAt === 'string' && Number.isFinite(Date.parse(news.syncedAt))))
    && ['cached', 'updated', 'unavailable', 'disabled'].includes(news.status ?? '');
}
