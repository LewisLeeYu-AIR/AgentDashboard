import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, screen, type BrowserWindow, type IpcMainEvent, type Point, type Rectangle } from 'electron';
import { writeFileAtomic } from '../core/config.js';
import { roundedOutline } from './agent-window.js';

interface Placement { bounds: Rectangle; maximized: boolean }
const placementPath = () => join(app.getPath('userData'), 'folder-window.json');

function loadPlacement(): Placement | undefined {
  try {
    const saved = JSON.parse(readFileSync(placementPath(), 'utf8'));
    const b = saved.bounds;
    if ([b.x, b.y, b.width, b.height].every(Number.isSafeInteger) && b.width > 0 && b.height > 0)
      return { bounds: b, maximized: saved.maximized === true };
  } catch { /* First launch or damaged placement. */ }
}

export function fitBounds(bounds: Rectangle | undefined, work: Rectangle) {
  const minWidth = Math.min(540, work.width);
  const minHeight = Math.min(560, work.height);
  const width = Math.min(work.width, Math.max(minWidth, bounds?.width ?? 860));
  const height = Math.min(work.height, Math.max(minHeight, bounds?.height ?? 680));
  const x = bounds?.x ?? work.x + Math.round((work.width - width) / 2);
  const y = bounds?.y ?? work.y + Math.round((work.height - height) / 2);
  return { width, height, minWidth, minHeight,
    x: Math.max(work.x, Math.min(x, work.x + work.width - width)),
    y: Math.max(work.y, Math.min(y, work.y + work.height - height)) };
}

export function restorePlacement() {
  const saved = loadPlacement();
  const display = saved ? screen.getDisplayMatching(saved.bounds) : screen.getPrimaryDisplay();
  return { bounds: fitBounds(saved?.bounds, display.workArea), maximized: saved?.maximized ?? false };
}

export function trackFolderWindow(win: BrowserWindow) {
  let lastSaved = '';
  function save() {
    if (win.isDestroyed() || win.isMinimized()) return;
    const json = JSON.stringify({ bounds: win.getNormalBounds(), maximized: win.isMaximized() });
    if (json === lastSaved) return;
    try {
      writeFileAtomic(placementPath(), json);
      lastSaved = json;
    } catch { console.warn('[shell] 窗口位置保存失败'); }
  }
  function shape() {
    if (process.platform !== 'win32' || win.isMinimized()) return;
    const [width, height] = win.getSize();
    win.setShape(win.isMaximized() ? [] : roundedOutline(width, height));
  }
  win.on('resize', shape);
  const onState = () => { shape(); save(); };
  win.on('maximize', onState);
  win.on('unmaximize', onState);
  win.on('restore', onState);
  win.on('moved', save);
  win.on('resized', save);
  win.on('close', save);
  shape();
}

// Windows' thick frame adds a visible non-client margin to a shaped window.
// Size from the inside edge instead, keeping the opposite edge stationary.
const edges = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'] as const;
type Edge = typeof edges[number];

export function resizeBounds(start: Rectangle, edge: Edge, dx: number, dy: number,
  minWidth: number, minHeight: number): Rectangle {
  const width = Math.max(minWidth, start.width + (edge.includes('w') ? -dx : edge.includes('e') ? dx : 0));
  const height = Math.max(minHeight, start.height + (edge.includes('n') ? -dy : edge.includes('s') ? dy : 0));
  return { width, height, x: start.x + (edge.includes('w') ? start.width - width : 0),
    y: start.y + (edge.includes('n') ? start.height - height : 0) };
}

export function installFolderControls(win: BrowserWindow, origin: string) {
  const isWindowFrame = (event: IpcMainEvent) => event.senderFrame === win.webContents.mainFrame
    && event.senderFrame.url.startsWith(origin + '/');
  win.webContents.ipc.on('folder-caption', (event: IpcMainEvent, action: string) => {
    if (!isWindowFrame(event)) return;
    switch (action) {
      case 'minimize': win.minimize(); break;
      case 'maximize':
        if (win.isMaximized()) win.unmaximize();
        else win.maximize();
        break;
      case 'close': win.close(); break;
    }
  });
  let gesture: { edge: Edge; bounds: Rectangle; pointer: Point } | undefined;
  const clear = () => { gesture = undefined; };
  win.on('blur', clear);
  win.on('maximize', clear);
  win.webContents.ipc.on('folder-resize', (event: IpcMainEvent, phase: string, edge?: Edge) => {
    if (!isWindowFrame(event) || win.isMaximized() || win.isMinimized()) return;
    const pointer = screen.getCursorScreenPoint();
    if (phase === 'start' && edge && edges.includes(edge)) {
      gesture = { edge, bounds: win.getBounds(), pointer };
    } else if (gesture && (phase === 'move' || phase === 'end')) {
      const [w, h] = win.getMinimumSize();
      win.setBounds(resizeBounds(gesture.bounds, gesture.edge, pointer.x - gesture.pointer.x,
        pointer.y - gesture.pointer.y, w, h));
      if (phase === 'end') clear();
    } else if (phase === 'cancel') clear();
  });
  const syncState = () => win.webContents.send('folder-maximized', win.isMaximized());
  win.webContents.on('did-finish-load', syncState);
  win.on('maximize', syncState);
  win.on('unmaximize', syncState);
}
