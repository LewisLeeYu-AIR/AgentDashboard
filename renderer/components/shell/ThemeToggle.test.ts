import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ThemeToggle } from './ThemeToggle';

vi.mock('../../lib/theme', () => ({
  currentTheme: () => 'dark',
  storedTheme: () => 'dark',
  applyTheme: () => {},
  saveTheme: () => {},
}));

const glass = readFileSync(new URL('../../styles/glass.css', import.meta.url), 'utf8');

describe('主题开关', () => {
  it('渲染为与设置按钮同款的 icon-button，展示当前主题图标，点击即切换', () => {
    const html = renderToStaticMarkup(createElement(ThemeToggle));
    expect(html).toContain('class="icon-button theme-toggle"');
    expect(html).toContain('role="switch"');
    expect(html).toContain('aria-checked="false"');
    expect(html).toContain('data-theme-mode="dark"');
    // 当前为深色，展示月亮图标；点击切换到浅色模式
    expect(html).toContain('aria-label="切换到浅色模式"');
    expect(html).toContain('M20.1 14.9A8.4');
    // 单个 SVG 图标，不再是滑动开关的轨道 + 滑块
    expect(html.match(/<svg/g)).toHaveLength(1);
    expect(html).not.toContain('theme-toggle__track');
    expect(html).not.toContain('theme-toggle__thumb');
    expect(html).not.toContain('<rect');
    expect(html).not.toContain('theme-toggle__pixel');
    expect(html).not.toContain('--scatter-');
  });

  it('主题切换按钮复用 icon-button 外形，不再使用胶囊滑块样式', () => {
    // 胶囊轨道 / 滑块样式已移除
    expect(glass).not.toContain('theme-toggle__thumb');
    expect(glass).not.toContain('theme-toggle__track');
    expect(glass).not.toMatch(/\.theme-toggle\s*\{[^}]*width:\s*68px/s);
    // 与设置按钮一致，参与通用 icon-button 悬停高光，不再被排除
    expect(glass).not.toContain(':not(.theme-toggle)');
    expect(glass).toContain('.theme-toggle svg {');
  });
});
