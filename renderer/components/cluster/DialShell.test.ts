import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Freshness, Health, Metric } from '../../../core/types';
import type { BootPhase } from '../../hooks/useStartupSelfTest';
import { DialShell } from './DialShell';

const now = Date.parse('2026-11-06T12:00:00Z');
// 40% 额度：稳态时蓝弧 / 指针都应落在 0.4
const metric: Metric = {
  kind: 'ratio', ratio: 0.4, remaining: null, limit: null, unit: 'pct',
  resetsAt: null, window: { kind: 'fiveHour', durationMs: null, startsAt: null },
};

function render(
  bootPhase: BootPhase,
  opts: { health?: Health; freshness?: Freshness } = {},
): string {
  return renderToStaticMarkup(createElement(DialShell, {
    metric, mode: 'arc', health: opts.health ?? 'ok', freshness: opts.freshness ?? 'fresh',
    now, bootPhase,
  }));
}

function tag(html: string, element: 'path' | 'g', marker: string): string {
  const found = (html.match(new RegExp(`<${element}\\b[^>]*>`, 'g')) ?? [])
    .find((candidate) => candidate.includes(marker));
  if (!found) throw new Error(`no <${element}> containing ${marker}`);
  return found;
}

function dashoffset(html: string): number {
  const match = tag(html, 'path', 'dial__quota').match(/dashoffset="([^"]+)"/i);
  if (!match) throw new Error('stroke-dashoffset missing');
  return Number(match[1]);
}

function needleAngle(html: string): number {
  const match = tag(html, 'g', 'dial__needle').match(/rotate\(([-\d.]+)deg\)/);
  if (!match) throw new Error('needle rotate missing');
  return Number(match[1]);
}

describe('blue quota arc follows the needle animation', () => {
  // 每个阶段：蓝弧揭示比例必须等于指针位置，而不是停留在静态数据值
  it.each([
    ['lamps', 100, 135],   // 归零：弧隐藏，指针在 0
    ['sweep', 0, 405],     // 扫到满：弧全亮，指针到满
    ['hold', 0, 405],      // 满量程停留
    ['settle', 60, 243],   // 回落到真实读数 40%
    ['done', 60, 243],     // 稳态 40%
  ] as const)('%s: dashoffset=%i, needle=%i deg', (phase, offset, angle) => {
    const html = render(phase);
    expect(dashoffset(html)).toBe(offset);
    expect(needleAngle(html)).toBe(angle);
  });

  it('gives the arc the same phase duration / easing as the needle', () => {
    const sweep = tag(render('sweep'), 'path', 'dial__quota');
    expect(sweep).toContain('stroke-dashoffset 1100ms');
    expect(sweep).toContain('var(--ease-sweep)');

    const settle = tag(render('settle'), 'path', 'dial__quota');
    expect(settle).toContain('stroke-dashoffset 750ms');
    expect(settle).toContain('var(--ease-mech)');
  });

  it('keeps the arc path mounted at zero so the sweep can grow from empty', () => {
    expect(render('lamps')).toContain('dial__quota');
  });

  it('shows segment seams only after the needle settles', () => {
    expect(render('sweep')).not.toContain('dial__segments');
    expect(render('done')).toContain('dial__segments');
  });

  it('still sweeps the arc with the needle when data is expired', () => {
    expect(dashoffset(render('sweep', { freshness: 'expired' }))).toBe(0);
    expect(dashoffset(render('done', { freshness: 'expired' }))).toBe(100);
  });
});
