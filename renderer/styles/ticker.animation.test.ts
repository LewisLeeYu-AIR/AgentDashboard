import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * ticker.css 横向滚动带的静态契约回归测试（仿 glass.animation.test.ts）。
 * 锁定方案 §4.4 的硬约束：只动画 transform、匀速循环、布局变量驱动、
 * 首尾渐隐不拦截指针、三种全局停齐备、reduced-motion 全停、无被禁属性。
 */

const css = readFileSync(new URL('./ticker.css', import.meta.url), 'utf8');
const code = css.replace(/\/\*[\s\S]*?\*\//g, '');

/** 取出某个 @header 的 { ... } 内容（按花括号计数，容忍嵌套）。 */
function block(source: string, header: RegExp): string {
  const start = source.search(header);
  if (start < 0) return '';
  const open = source.indexOf('{', start);
  if (open < 0) return '';
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}' && --depth === 0) return source.slice(open + 1, i);
  }
  return '';
}

describe('ticker.css 横向滚动带 · 静态契约', () => {
  it('keyframes 存在且只动画 transform（translate3d），不动画 opacity / filter', () => {
    const kf = block(code, /@keyframes\s+ticker-scroll\b/);
    expect(kf).not.toBe('');
    expect(kf).toMatch(/transform\s*:\s*translate3d/);
    expect(kf).toMatch(/translate3d\(\s*calc\(\s*-1\s*\*\s*var\(--ticker-shift/);
    expect(kf).not.toMatch(/\bopacity\s*:/);
    expect(kf).not.toMatch(/\bfilter\s*:/);
  });

  it('动画匀速线性、infinite，时长由 --ticker-duration 驱动', () => {
    const anim = code.match(/animation:\s*ticker-scroll[^;]*;/)?.[0] ?? '';
    expect(anim).toMatch(/\blinear\b/);
    expect(anim).toMatch(/infinite/);
    expect(anim).toMatch(/var\(--ticker-duration/);
  });

  it('轨道提升为合成层（will-change: transform）', () => {
    expect(block(code, /\.ticker__track\s*\{/)).toMatch(/will-change:\s*transform/);
  });

  it('首尾渐隐用 mask 且副本 cell 不拦截指针', () => {
    const viewport = block(code, /\.ticker__viewport\s*\{/);
    expect(viewport).toMatch(/mask-image:\s*linear-gradient/);
    expect(viewport).toMatch(/overflow:\s*hidden/);
    expect(block(code, /\.ticker__cell\[aria-hidden='true'\]/)).toMatch(/pointer-events:\s*none/);
  });

  it('三种全局停齐备：is-settings-open / is-page-hidden / reduced-motion', () => {
    for (const state of ['is-settings-open', 'is-page-hidden']) {
      expect(code).toContain(`html.${state} .ticker__track`);
    }
    expect(code).toMatch(/animation-play-state:\s*paused/);
    expect(code).toMatch(/prefers-reduced-motion:\s*reduce/);
    expect(code).toMatch(/animation:\s*none\s*!important/);
  });

  it('移动条：独立短条整体平移（transform），无固定轨道/进度填充/播放条样式', () => {
    const shell = block(code, /\.ticker-shell\s*\{/);
    expect(shell).toMatch(/max-width:\s*1480px/);
    const rail = block(code, /\.ticker__scrub-rail\s*\{/);
    expect(rail).toMatch(/position:\s*relative/);
    const bar = block(code, /\.ticker__scrub-bar\s*\{/);
    expect(bar).toMatch(/will-change:\s*transform/);
    expect(bar).toMatch(/position:\s*absolute/);
    expect(bar).toMatch(/cursor:\s*grab/);
    expect(bar).toMatch(/touch-action:\s*none/);
    // 明确不能退化成播放条：无 range input、无进度填充变量、无滑块伪元素
    expect(code).not.toMatch(/-webkit-slider/);
    expect(code).not.toMatch(/--scrub-fill/);
    expect(code).not.toMatch(/type=["']?range/);
  });

  it('不引入会击穿性能预算的属性（filter / mix-blend-mode / feTurbulence / background-position）', () => {
    expect(code).not.toMatch(/(?<![\w-])filter\s*:/);
    expect(code).not.toMatch(/mix-blend-mode/);
    expect(code).not.toMatch(/feTurbulence/);
    expect(code).not.toMatch(/background-position/);
  });
});
