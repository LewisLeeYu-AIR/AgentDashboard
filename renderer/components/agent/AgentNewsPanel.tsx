import { useEffect, useState } from 'react';
import type { LaunchTool } from '../../../core/agent-launch-contract';
import type { AgentNews } from '../../../core/agent-news-contract';
import { getAgentNews } from '../../api';

export function AgentNewsPanel({ tool }: { tool: LaunchTool }) {
  const [news, setNews] = useState<AgentNews | null>(null);
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let generation = 0;
    let timer: number | undefined;
    const stopPolling = () => {
      if (timer !== undefined) { window.clearInterval(timer); timer = undefined; }
    };
    async function refresh(cachedFirst: boolean) {
      const current = ++generation;
      const active = () => !signal.aborted && current === generation;
      setOffline(!navigator.onLine);
      try {
        if (cachedFirst || !navigator.onLine) {
          const cached = await getAgentNews(tool, true, signal);
          if (!active()) return;
          setNews(cached);
          if (cached.status === 'disabled') { stopPolling(); return; }
        }
        if (!navigator.onLine) return;
        const updated = await getAgentNews(tool, false, signal);
        if (!active()) return;
        setNews(updated);
        if (updated.status === 'disabled') stopPolling();
      } catch {
        if (active()) setNews(prev => prev?.status === 'disabled' ? prev : ({ items: [], syncedAt: null, ...prev, status: 'unavailable' }));
      }
    }
    const reconnect = () => void refresh(false);
    const disconnect = () => void refresh(true);
    void refresh(true);
    timer = window.setInterval(reconnect, 300_000);
    window.addEventListener('online', reconnect);
    window.addEventListener('offline', disconnect);
    return () => {
      controller.abort();
      stopPolling();
      window.removeEventListener('online', reconnect);
      window.removeEventListener('offline', disconnect);
    };
  }, [tool]);
  // 未显式配置外部资讯源时默认隐藏整个板块，避免无配置时闪烁或误导
  if (!news || news.status === 'disabled') return null;
  const count = news.items.length;
  const note = offline ? (news.syncedAt ? '当前离线，显示上次简报' : '当前离线，暂无已保存的简报')
    : news.status === 'unavailable' ? '新闻源暂时无法更新'
    : !news.syncedAt ? '正在获取简报…'
    : count === 0 ? '近 7 天暂无相关报道' : '';
  return <section className="agent-detail__panel agent-news" aria-labelledby="agent-news-title">
    <h2 id="agent-news-title">Agent 动态</h2>
    {news.items.map(item => <article key={item.url}>
      <a href={item.url} target="_blank" rel="noopener noreferrer">{item.summary}</a>
    </article>)}
    {note && <p className="agent-detail__note" role="status">{note}</p>}
  </section>;
}
