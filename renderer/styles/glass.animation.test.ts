import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * glass.css §12 环境光 sheen 的静态契约回归测试。
 *
 * 背景：v4.8 把动画调得过弱（±1.6% 位移 / 46s / 恒定 opacity），
 * 结果「playState=running 但肉眼看不见」。v4.9 修复为大幅缓慢扫动
 * （±22%）+ 提高光带权重。这里的断言把「可见」所需的下限固化下来，
 * 防止后续调参时又退回到不可见状态；真实运行行为由
 * build/verification/glass_animation_qa.py 在浏览器里验证。
 */

const css = readFileSync(new URL('./glass.css', import.meta.url), 'utf8');
// 去掉注释：§12 注释里列举了被禁用的属性名，不能让它们参与禁用项断言
const code = css.replace(/\/\*[\s\S]*?\*\//g, '');
// §12 只有一处 --sheen-* token，从它到文件末尾即 sheen 区块
const sheen = code.slice(code.indexOf('--sheen-wide:'));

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

const tokens = (name: string): number[] =>
  [...code.matchAll(new RegExp(`${name}\\s*:\\s*([\\d.]+)`, 'g'))].map((m) => Number(m[1]));

const percentages = (text: string): number[] =>
  [...text.matchAll(/(-?[\d.]+)%/g)].map((m) => Math.abs(Number(m[1])));

describe('glass.css 环境光 sheen · 静态契约', () => {
  it('两层 keyframes 存在，且只动画 transform（不动画 opacity / filter）', () => {
    for (const name of ['sheen-wide-drift', 'sheen-narrow-drift']) {
      const kf = block(code, new RegExp(`@keyframes\\s+${name}\\b`));
      expect(kf, `${name} 缺失`).not.toBe('');
      expect(kf).toMatch(/transform\s*:\s*translate3d/);
      expect(kf).not.toMatch(/\bopacity\s*:/);
      expect(kf).not.toMatch(/\bfilter\s*:/);
    }
  });

  it('扫动幅度足够可见：宽层 / 窄层最大位移 ≥ 15%（v4.8 的 1.6% 视为回归）', () => {
    for (const name of ['sheen-wide-drift', 'sheen-narrow-drift']) {
      const kf = block(code, new RegExp(`@keyframes\\s+${name}\\b`));
      expect(Math.max(...percentages(kf)), `${name} 位移幅度过小`).toBeGreaterThanOrEqual(15);
    }
  });

  it('两层动画为极慢常驻（≥20s）、steps 低频、infinite alternate', () => {
    const anims = [...code.matchAll(/animation:\s*(sheen-(?:wide|narrow)-drift)[^;]*;/g)].map((m) => m[0]);
    expect(anims).toHaveLength(2);
    for (const anim of anims) {
      expect(anim).toMatch(/steps\(\s*\d+/);
      expect(anim).toMatch(/infinite/);
      expect(anim).toMatch(/alternate/);
      expect(anim).toMatch(/var\(--sheen-dur-(wide|narrow)\)/);
    }
    expect(tokens('--sheen-dur-wide')[0]).toBeGreaterThanOrEqual(20);
    expect(tokens('--sheen-dur-narrow')[0]).toBeGreaterThanOrEqual(20);
  });

  it('明暗各有独立的 opacity 权重，暗色窄而暗（窄层权重高于宽层）', () => {
    const wide = tokens('--sheen-wide-opacity');
    const narrow = tokens('--sheen-narrow-opacity');
    expect(wide).toHaveLength(2);
    expect(narrow).toHaveLength(2);
    expect(wide.every((v) => v > 0)).toBe(true);
    expect(narrow.every((v) => v > 0)).toBe(true);
    // 顺序：:root（暗）→ :root[data-theme="light"]（浅）
    expect(narrow[0]).toBeGreaterThan(wide[0]); // 暗色：窄层主导
    expect(wide[1]).toBeGreaterThan(narrow[1]); // 浅色：宽层主导
    expect(wide[1]).toBeGreaterThan(wide[0]); // 浅色整体更亮
  });

  it('画在玻璃之上：z-index 50、不拦截指针', () => {
    const shell = block(code, /\.ambient-sheen\s*\{/);
    expect(shell).toMatch(/z-index:\s*50/);
    expect(shell).toMatch(/pointer-events:\s*none/);
    expect(shell).toMatch(/position:\s*fixed/);
  });

  it('明暗切换靠 opacity 过渡连续形变（伪元素上有 transition）', () => {
    const shared = block(code, /\.ambient-sheen::before,\s*\.ambient-sheen::after\s*\{/);
    expect(shared).toMatch(/transition:\s*opacity/);
  });

  it('全停策略齐备：设置浮层 / 页面隐藏 / reduced-motion', () => {
    for (const state of ['is-settings-open', 'is-page-hidden']) {
      expect(sheen).toContain(`html.${state} .ambient-sheen::before`);
      expect(sheen).toContain(`html.${state} .ambient-sheen::after`);
    }
    expect(sheen).toMatch(/animation-play-state:\s*paused/);
    expect(sheen).toMatch(/prefers-reduced-motion:\s*reduce/);
    expect(sheen).toMatch(/animation:\s*none\s*!important/);
  });

  it('不引入会击穿性能预算的属性（filter / mix-blend-mode / feTurbulence / background-position）', () => {
    expect(sheen).not.toMatch(/(?<![\w-])filter\s*:/);
    expect(sheen).not.toMatch(/mix-blend-mode/);
    expect(sheen).not.toMatch(/feTurbulence/);
    expect(sheen).not.toMatch(/background-position/);
  });
});
