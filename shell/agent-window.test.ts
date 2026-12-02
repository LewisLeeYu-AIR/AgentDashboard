import { EventEmitter } from 'node:events';
import type { BrowserWindow, Rectangle } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { detailPlacement, installAgentWindows } from './agent-window.js';

vi.mock('electron', () => ({
  screen: { getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) },
}));

describe('independent agent windows', () => {
  it('centers and cascades within the source display, including negative coordinates', () => {
    const work = { x: -1920, y: 0, width: 1920, height: 1080 };
    const source = { x: -1700, y: 200, width: 1000, height: 720 };
    const first = detailPlacement(source, work, 0);
    expect(first).toEqual({ x: -1860, y: 220, width: 1320, height: 680 });
    expect(detailPlacement(source, work, 1)).toEqual({ ...first, x: first.x + 24, y: first.y + 24 });
    const small = { x: -640, y: -480, width: 640, height: 480 };
    expect(detailPlacement(source, small, 5)).toEqual(small);
  });

  it('opens the same agent twice and returns from one without closing its sibling', () => {
    const handler = vi.fn();
    const source = {
      webContents: { setWindowOpenHandler: handler, getZoomFactor: () => 1 },
      getContentBounds: () => ({ x: 100, y: 100, width: 1000, height: 720 }),
      isAlwaysOnTop: () => false, isDestroyed: () => false, isVisible: () => true,
      isMinimized: () => false, showInactive: vi.fn(), focus: vi.fn(),
    };
    const origin = 'http://127.0.0.1:12345';
    const makeChild = (_path: string, _bounds: Rectangle) => Object.assign(new EventEmitter(), {
      webContents: { ipc: new EventEmitter(), mainFrame: { url: origin + '/agent/codex' } },
      close: vi.fn(), getBounds: () => _bounds, setAlwaysOnTop: vi.fn(),
    });
    const create = vi.fn(makeChild);
    installAgentWindows(source as unknown as BrowserWindow, origin,
      (path, bounds) => create(path, bounds) as unknown as BrowserWindow);
    const open = handler.mock.calls[0][0];
    const url = origin + '/agent/codex?standalone=1&x=50&y=90';
    open({ url }); open({ url });
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[1][1].x).toBe(create.mock.calls[0][1].x + 24);
    const [first, second] = create.mock.results.map(result => result.value);
    second.webContents.ipc.emit('agent-return', { senderFrame: second.webContents.mainFrame }, true);
    expect(second.close).toHaveBeenCalledOnce();
    expect(first.close).not.toHaveBeenCalled();
    second.emit('closed');
    expect(source.focus).toHaveBeenCalledOnce();
  });

  it('handles malformed URLs safely and routes cross-origin external links to onExternal', () => {
    const handler = vi.fn();
    const onExternal = vi.fn();
    const source = {
      webContents: { setWindowOpenHandler: handler, getZoomFactor: () => 1 },
      getContentBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }),
      isAlwaysOnTop: () => false, isDestroyed: () => false, isVisible: () => true,
      isMinimized: () => false, showInactive: vi.fn(), focus: vi.fn(),
    };
    const create = vi.fn();
    installAgentWindows(source as unknown as BrowserWindow, 'http://127.0.0.1:12345', create, onExternal);
    const open = handler.mock.calls[0][0];

    expect(() => open({ url: 'not-a-valid-url' })).not.toThrow();
    expect(open({ url: 'not-a-valid-url' })).toEqual({ action: 'deny' });
    expect(onExternal).not.toHaveBeenCalled();

    expect(open({ url: 'https://aihot.news/items/123' })).toEqual({ action: 'deny' });
    expect(onExternal).toHaveBeenCalledExactlyOnceWith('https://aihot.news/items/123');
    expect(create).not.toHaveBeenCalled();
  });
});
