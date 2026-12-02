import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { buildMockSnapshot } from '../../../core/providers/mock';
import { LcdPanel } from './LcdPanel';

describe('消耗栏统一显示 token 量', () => {
  const agent = { ...buildMockSnapshot('codex', 'normal'), burn: {
    kind: 'counter' as const, value: 123, unit: 'token' as const, period: 'week' as const,
    periodStart: '2026-11-02T00:00:00Z',
  } };

  it('AUTO 显示 token 数值并统一带 tok 单位', () => {
    const html = renderToStaticMarkup(createElement(LcdPanel, { agent, freshness: 'fresh', now: Date.now() }));
    expect(html).toContain('消耗');
    expect(html).toContain('>123<');
    expect(html).toContain('tok');
    expect(html).not.toContain('相对阈值');
    expect(html).not.toContain('分钟前');
  });

  it('显式口径与快照不同则显示不可用，不给旧数字换标签', () => {
    const html = renderToStaticMarkup(createElement(LcdPanel, {
      agent, freshness: 'fresh', now: Date.now(), tokenCounterPeriod: 'day',
    }));
    expect(html).toContain('消耗');
    expect(html).toContain('>—<');
    expect(html).toContain('tok');
    expect(html).not.toContain('>123<');
  });

  it('没有日志时不把消耗显示成零', () => {
    const html = renderToStaticMarkup(createElement(LcdPanel, {
      agent: { ...agent, burn: null }, freshness: 'fresh', now: Date.now(), tokenCounterPeriod: 'window',
    }));
    expect(html).toContain('消耗');
    expect(html).toContain('>—<');
    expect(html).toContain('tok');
  });

  it('余额主表也统一显示消耗 token 量，不再显示相对阈值', () => {
    const html = renderToStaticMarkup(createElement(LcdPanel, {
      agent: { ...agent, primary: { kind: 'absolute', value: 12, unit: 'usd', threshold: 5 } },
      freshness: 'fresh', now: Date.now(), tokenCounterPeriod: 'week',
    }));
    expect(html).toContain('消耗');
    expect(html).toContain('>123<');
    expect(html).toContain('tok');
    expect(html).not.toContain('相对阈值');
  });

  it('数据陈旧时消耗栏仍是统一的 token 显示', () => {
    const html = renderToStaticMarkup(createElement(LcdPanel, { agent, freshness: 'stale', now: Date.now() }));
    expect(html).toContain('消耗');
    expect(html).toContain('tok');
    expect(html).not.toContain('分钟前');
  });

  it('大额积分保留数量级与 pt 单位', () => {
    const html = renderToStaticMarkup(createElement(LcdPanel, {
      agent: { ...agent, primary: { kind: 'absolute', value: 12_345, unit: 'point', threshold: null },
        burn: { ...agent.burn, value: 12_345 } },
      freshness: 'fresh', now: Date.now(),
    }));
    expect(html).toContain('>12.3<');
    expect(html).toContain('>k<');
    expect(html).toContain('>pt<');
  });

  it('百万级 token 保留数量级后缀', () => {
    const html = renderToStaticMarkup(createElement(LcdPanel, {
      agent: { ...agent, burn: { ...agent.burn, value: 236_505_903 } },
      freshness: 'fresh', now: Date.now(),
    }));
    expect(html).toContain('>236.5<');
    expect(html).toContain('>m<');
    expect(html).toContain('tok');
  });
});
