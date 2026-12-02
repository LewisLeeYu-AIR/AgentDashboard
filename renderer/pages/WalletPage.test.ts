import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AgentSnapshot } from '../../core/types';
import { WalletDeck, type WalletMotion } from '../components/wallet/WalletDeck';
import { WalletPage } from './WalletPage';

vi.mock('../components/shell/ThemeToggle', () => ({ ThemeToggle: () => null }));

const now = Date.parse('2026-11-19T10:00:00Z');

function render(count: number, motion: WalletMotion = 'idle') {
  const agents = Array.from({ length: count }, (_, i): AgentSnapshot => ({
    id: `agent-${i}`, name: `Agent ${i}`, providerName: '供应商',
    source: i === 0 ? 'mock' : 'api', health: 'ok', fetchedAt: new Date(now).toISOString(),
    primary: { kind: 'absolute', value: 12, unit: 'usd', threshold: null },
    secondary: null, burn: null, reset: null,
  }));
  return renderToStaticMarkup(createElement(WalletPage, {
    snapshot: { agents, errors: [], fetchedAt: new Date(now).toISOString() },
    now, connection: 'online', refreshing: false, motion, onRefresh: () => {},
    onOpenAgent: () => {}, onOpenOverview: () => {},
  }));
}

describe('WalletPage', () => {
  it('shows agents in source order, with status, demo and the overview last', () => {
    const html = render(7);
    expect(html.match(/data-agent-id="([^"]+)"/g)).toEqual(
      Array.from({ length: 7 }, (_, i) => `data-agent-id="agent-${i}"`),
    );
    expect(html).toContain('aria-label="Agent 0，供应商，演示"');
    expect(html).toContain('title="演示"');
    expect(html).toContain('>DEMO<');
    expect(html).not.toContain('data-wallet-focus="more"');
    expect(html.indexOf('data-wallet-focus="overview"')).toBeGreaterThan(html.indexOf('data-agent-id="agent-6"'));
    expect(html.match(/class="wallet-card-slot"/g)).toHaveLength(7);
    expect(html).not.toContain('class="wallet-card__plus"');
    expect(html).toMatch(/<header class="wallet-overview-header"><span>全部仪表<\/span><button[^>]+data-wallet-focus="overview"[^>]+aria-label="进入总览"[^>]*><svg[^>]+aria-hidden="true"/);
  });

  it('shows six agents, more and overview when the stack overflows', () => {
    const html = render(8);
    expect(html.match(/data-agent-id=/g)).toHaveLength(6);
    expect(html.indexOf('data-wallet-focus="more"')).toBeLessThan(html.indexOf('data-wallet-focus="overview"'));
    expect(html.match(/class="wallet-card-slot"/g)).toHaveLength(7);
  });

  it('shows the settings entry and overview in an empty snapshot', () => {
    const html = render(0);
    expect(html).toContain('尚未发现 agent');
    expect(html).toContain('全部仪表');
    expect(html.match(/class="wallet-card-slot"/g)).toHaveLength(1);
  });

  it('gives each agent its own brand accent color', () => {
    const brands: Array<[string, string]> = [
      ['claude-code', 'claude'], ['codex', 'codex'], ['zcode', 'zcode'],
      ['workbuddy', 'workbuddy'], ['deepseek-harness:account', 'deepseek'], ['hermes:main', 'hermes'],
    ];
    const agents = brands.map(([id]): AgentSnapshot => ({
      id, name: id, providerName: '供应商',
      source: 'api', health: 'ok', fetchedAt: new Date(now).toISOString(),
      primary: { kind: 'absolute', value: 12, unit: 'usd', threshold: null },
      secondary: null, burn: null, reset: null,
    }));
    const html = renderToStaticMarkup(createElement(WalletPage, {
      snapshot: { agents, errors: [], fetchedAt: new Date(now).toISOString() },
      now, connection: 'online', refreshing: false, onRefresh: () => {},
      onOpenAgent: () => {}, onOpenOverview: () => {},
    }));
    for (const [id, accent] of brands) {
      expect(html).toContain(`class="wallet-card wallet-accent--${accent}" data-agent-id="${id}"`);
    }
  });

  it('puts the top-bar controls on the folder cover instead of a separate header', () => {
    const html = render(2);
    expect(html).not.toContain('class="dashboard-header"');
    expect(html).toContain('class="sr-only" tabindex="-1">AGENTDASHBOARD</h1>');
    expect(html).toContain('class="wallet-pack__toolbar"');
    expect(html).toContain('aria-label="打开设置"');
    expect(html).toContain('class="refresh-button"');
    expect(html.indexOf('class="wallet-pack__front"')).toBeLessThan(html.indexOf('class="wallet-pack__toolbar"'));
    expect(html).not.toMatch(/打开文件夹|收起文件夹|wallet-folder-toggle/);
    expect(html).not.toMatch(/<button[^>]*class="wallet-pack__front"/);
  });
});

describe('WalletDeck motion', () => {
  it('only adds a motion class when requested and preserves slot order', () => {
    for (const motion of ['idle', 'intro', 'quick'] as const) {
      const html = render(8, motion);
      const openingTag = html.match(/<div class="wallet-deck[^>]+>/)?.[0];
      expect(openingTag).toContain(`data-motion="${motion}"`);
      expect(openingTag?.includes(` is-${motion}`)).toBe(motion !== 'idle');
      expect([...html.matchAll(/--slot:(\d);--reveal-index:(\d)/g)].map((match) => match.slice(1)))
        .toEqual(Array.from({ length: 7 }, (_, i) => [String(i), String(i)]));
    }
  });

  it('can reuse the video reveal order while retaining card geometry', () => {
    const html = renderToStaticMarkup(createElement(WalletDeck, {
      agentCount: 3, onOpenOverview: () => {}, stageHeight: 580, motion: 'intro', revealOrder: [1, 0, 2],
      children: [0, 1, 2].map((slot) => createElement('button', { key: slot }, slot)),
    }));
    expect([...html.matchAll(/--slot:(\d);--reveal-index:(\d)/g)].map((match) => match.slice(1)))
      .toEqual([['0', '1'], ['1', '0'], ['2', '2']]);
  });
});
