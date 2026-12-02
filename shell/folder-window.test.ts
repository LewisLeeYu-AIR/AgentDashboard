import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserWindow } from 'electron';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { fitBounds, installFolderControls, resizeBounds, restorePlacement, trackFolderWindow } from './folder-window.js';
import { roundedOutline } from './agent-window.js';

const monitor = vi.hoisted(() => ({ workArea: { x: 0, y: 0, width: 1280, height: 720 } }));
const profile = mkdtempSync(join(tmpdir(), 'folder-placement-'));
vi.mock('electron', () => ({
  app: { getPath: () => profile },
  screen: { getPrimaryDisplay: () => monitor, getDisplayMatching: () => monitor },
}));
afterAll(() => rmSync(profile, { recursive: true, force: true }));

describe('folder placement', () => {
  it('routes caption clicks from the main document to the existing window actions', () => {
    const origin = 'http://127.0.0.1:12345';
    const mainFrame = { url: origin + '/agent/codex' };
    const ipc = new EventEmitter();
    const win = Object.assign(new EventEmitter(), {
      webContents: Object.assign(new EventEmitter(), { ipc, mainFrame }),
      minimize: vi.fn(), maximize: vi.fn(), unmaximize: vi.fn(), close: vi.fn(),
      isMaximized: vi.fn(() => false),
    });
    installFolderControls(win as unknown as BrowserWindow, origin);
    const click = (action: string) => ipc.emit('folder-caption', { senderFrame: mainFrame }, action);
    click('minimize');
    click('maximize');
    win.isMaximized.mockReturnValue(true);
    click('maximize');
    click('close');
    ipc.emit('folder-caption', { senderFrame: { ...mainFrame } }, 'close');
    mainFrame.url = 'about:blank';
    click('close');
    for (const action of [win.minimize, win.maximize, win.unmaximize, win.close]) {
      expect(action).toHaveBeenCalledOnce();
    }
  });
  it('keeps a level top edge between four matching rounded corners', () => {
    const width = 720;
    const height = 600;
    const outline = roundedOutline(width, height);
    const contains = (x: number, y: number) => outline.some((row) =>
      x >= row.x && x < row.x + row.width && y >= row.y && y < row.y + row.height);

    for (let x = 14; x < width - 14; x++) expect(contains(x, 0)).toBe(true);
    for (const x of [0, width - 1]) {
      expect(contains(x, 0)).toBe(false);
      expect(contains(x, height - 1)).toBe(false);
      expect(contains(x, 14)).toBe(true);
      expect(contains(x, height - 15)).toBe(true);
    }
  });

  it('resizes from inside the outline and anchors the opposite corner at minimum size', () => {
    const initial = { x: -800, y: 30, width: 720, height: 640 };
    expect(resizeBounds(initial, 'nw', 300, 150, 540, 560))
      .toEqual({ x: -620, y: 110, width: 540, height: 560 });
    expect(resizeBounds(initial, 'se', 75, 20, 540, 560))
      .toEqual({ ...initial, width: 795, height: 660 });
    expect(resizeBounds(initial, 'w', -28, 90, 540, 560))
      .toEqual({ ...initial, x: -828, width: 748 });
  });
  it.skipIf(process.platform !== 'win32')('keeps the rounded window across navigation, resize and restore', () => {
    const webContents = new EventEmitter();
    const win = Object.assign(new EventEmitter(), {
      webContents, isDestroyed: () => false, isMinimized: () => false, isMaximized: vi.fn(() => false),
      getSize: vi.fn(() => [860, 680]), getNormalBounds: () => ({ x: 0, y: 0, width: 860, height: 680 }), setShape: vi.fn(),
    });
    trackFolderWindow(win as unknown as BrowserWindow);
    const navigate = (path: string) => webContents.emit('did-navigate-in-page', {}, 'http://localhost' + path, true);
    navigate('/overview');
    navigate('/settings');
    navigate('/');
    expect(win.setShape).toHaveBeenCalledTimes(1);
    expect(win.setShape).toHaveBeenLastCalledWith(roundedOutline(860, 680));
    win.getSize.mockReturnValue([720, 600]);
    win.emit('resize');
    expect(win.setShape).toHaveBeenLastCalledWith(roundedOutline(720, 600));
    win.isMaximized.mockReturnValue(true);
    win.emit('maximize');
    expect(win.setShape).toHaveBeenLastCalledWith([]);
    win.isMaximized.mockReturnValue(false);
    win.emit('unmaximize');
    expect(win.setShape).toHaveBeenLastCalledWith(roundedOutline(720, 600));
  });
  it('fits a disconnected or oversized display into the available work area', () => {
    expect(fitBounds({ x: 2500, y: -900, width: 2000, height: 900 }, monitor.workArea))
      .toMatchObject(monitor.workArea);
    expect(fitBounds(undefined, { x: -500, y: 0, width: 500, height: 400 }))
      .toEqual({ x: -500, y: 0, width: 500, height: 400, minWidth: 500, minHeight: 400 });
  });

  it('keeps the restore rectangle while maximized and ignores minimized geometry', () => {
    const normal = { x: 130, y: 90, width: 720, height: 600 };
    let maximized = false;
    let minimized = false;
    const win = Object.assign(new EventEmitter(), {
      isDestroyed: () => false, isMinimized: () => minimized, isMaximized: () => maximized,
      webContents: new EventEmitter(), getNormalBounds: () => normal, getSize: () => [720, 600], setShape: vi.fn(),
    });
    trackFolderWindow(win as unknown as BrowserWindow);
    win.emit('resized');
    maximized = true;
    win.emit('maximize');
    minimized = true;
    maximized = false;
    win.emit('close');
    expect(restorePlacement()).toMatchObject({ bounds: normal, maximized: true });
  });
});
