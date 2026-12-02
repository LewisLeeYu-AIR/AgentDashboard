import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('./wallet.css', import.meta.url), 'utf8');
const keyframes = new Map([...css.matchAll(/@keyframes\s+(wallet-[\w-]+)\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g)]
  .map(([, name, rules]) => [name, rules]));

function animatedProperties(name: string) {
  return new Set([...keyframes.get(name)!.matchAll(/([\w-]+)\s*:/g)].map((match) => match[1]));
}

describe('wallet animation contract', () => {
  it('raises and restacks cards with transforms alone', () => {
    for (const name of ['wallet-card-rise', 'wallet-card-restack']) {
      expect(animatedProperties(name)).toEqual(new Set(['transform']));
      expect(keyframes.get(name)).toContain('var(--wallet-rise)');
    }
    expect(animatedProperties('wallet-pack-in')).toEqual(new Set(['opacity', 'transform']));
    for (const name of keyframes.keys()) {
      expect([...animatedProperties(name)].every((property) => ['opacity', 'transform'].includes(property)), name)
        .toBe(true);
    }
  });

  it('uses a 150ms hold and an adaptive reveal delay', () => {
    expect(css).toMatch(/--wallet-start-delay:\s*650ms/);
    expect(css).toMatch(/cubic-bezier\(0\.16, 1, 0\.3, 1\)/);
    expect(css).toMatch(/animation:\s*wallet-pack-in 500ms/);
    expect(css).toMatch(/animation:\s*wallet-card-rise 240ms/);
    expect(css).toMatch(/var\(--wallet-start-delay\)\s*\+\s*var\(--reveal-index\)\s*\*\s*var\(--wallet-stagger\)/);
    expect(css).toMatch(/animation:\s*wallet-card-restack 180ms/);
    expect(css).toMatch(/80ms\s*\+\s*var\(--reveal-index\)\s*\*\s*20ms/);
  });

  it('keeps the flat cover in front of the stack', () => {
    expect(css).toContain('.wallet-overview-header');
    expect(css).toMatch(/z-index:\s*calc\(var\(--wallet-stack-count\) - var\(--slot\)\)/);
    expect(css).toMatch(/overflow:\s*hidden/);
    expect(css).toMatch(/contain:\s*paint/);
    expect(css).toMatch(/height:\s*calc\(var\(--wallet-pack-height\) \+ var\(--wallet-pitch\)\)/);
    expect(css).not.toMatch(/(?:^|[;{])\s*(?:filter|mix-blend-mode|background-position)\s*:|feTurbulence/im);
    expect(css.match(/animation:[^;{}]*\binfinite\b/g)).toEqual(['animation: wallet-brand-pulse 2s ease-in-out infinite']);
    const hints = [...css.matchAll(/([^{}]+)\{\s*will-change:\s*transform;?\s*\}/g)];
    expect((css.match(/will-change:/g) ?? []).length).toBe(hints.length);
    expect(hints.every(([, selector]) => /\.wallet-deck\.(is-intro|is-quick)|\.agent-flight-layer/.test(selector))).toBe(true);
  });

  it('keeps wallet card content nudged upward for optical centering', () => {
    const label = css.match(/\.wallet-card__label\s*\{([\s\S]*?)\}/)?.[1] ?? '';
    expect(label).toMatch(/transform:\s*translateY\(-2px\)/);
  });

  it('aligns label details and truncates long text', () => {
    expect(css).toMatch(/\.wallet-card__detail\s*\{\s*justify-content:\s*flex-end/);
    expect(css).toMatch(/\.wallet-card__provider\s*\{[^{}]*text-overflow:\s*ellipsis/);
  });

  it('disables keyframes and transitions in reduced motion', () => {
    expect(css).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*animation:\s*none !important/);
    expect(css).toMatch(/transition-duration:\s*0ms !important/);
  });
});
