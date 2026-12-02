import { routeToPath } from './route';

declare global {
  interface Window { returnToAgentSource?: () => void }
}

export function openAgentWindow(agent: { id: string }, source: Element) {
  const icon = source.querySelector('.agent-icon, .agent-icon-fallback') ?? source;
  const rect = icon.getBoundingClientRect();
  const url = new URL(routeToPath({ view: 'agent', agentId: agent.id }), window.location.origin);
  url.searchParams.set('standalone', '1');
  url.searchParams.set('x', String(Math.round(rect.x + rect.width / 2)));
  url.searchParams.set('y', String(Math.round(rect.y + rect.height / 2)));
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) url.searchParams.set('motion', 'off');
  window.open(url.href, '_blank');
}

export function revealAgentTab(element: HTMLElement, onReturn?: () => void) {
  const query = new URLSearchParams(location.search);
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  if (!query.has('x') || motion.matches || query.get('motion') === 'off') {
    onReturn?.();
    return;
  }
  const { width, height } = element.getBoundingClientRect();
  const x = Math.max(0, Math.min(width, Number(query.get('x')) || 0));
  const y = Math.max(0, Math.min(height, Number(query.get('y')) || 0));
  const frames = Array.from({ length: 21 }, (_, i) => {
    const t = 1 - (1 - i / 20) ** 2;
    const left: string[] = [], right: string[] = [];
    for (let row = 0; row <= 16; row++) {
      const v = row / 16;
      const spread = t ** (.7 + 2.8 * v * v);
      const py = (y - 12 + 24 * v) * (1 - t) + height * v * t;
      left.push(`${(x - 12) * (1 - spread)}px ${py}px`);
      right.unshift(`${(x + 12) * (1 - spread) + width * spread}px ${py}px`);
    }
    return { clipPath: `polygon(${left.concat(right).join(',')})` };
  });
  const animation = element.animate(frames, { duration: 450, direction: onReturn ? 'reverse' : 'normal',
    fill: onReturn ? 'forwards' : 'none' });
  if (onReturn) {
    animation.onfinish = onReturn;
    animation.oncancel = onReturn;
  }
  const stop = () => animation.cancel();
  motion.addEventListener('change', stop);
  return () => { motion.removeEventListener('change', stop); stop(); };
}
