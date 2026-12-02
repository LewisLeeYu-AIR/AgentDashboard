import { screen, type BrowserWindow, type Rectangle, type Point } from 'electron';

export function roundedOutline(width: number, height: number): Rectangle[] {
  const radius = Math.min(14, Math.floor(Math.min(width, height) / 2));
  const rows: Rectangle[] = [];
  for (let y = 0; y < radius; y++) {
    const inset = Math.round(radius - Math.sqrt(radius ** 2 - (radius - y - .5) ** 2));
    rows.push({ x: inset, y, width: width - 2 * inset, height: 1 },
      { x: inset, y: height - 1 - y, width: width - 2 * inset, height: 1 });
  }
  rows.push({ x: 0, y: radius, width, height: height - 2 * radius });
  return rows;
}

export function detailPlacement(source: Rectangle, work: Rectangle, index: number): Rectangle {
  const width = Math.min(work.width, 1320);
  const height = Math.min(work.height, 680);
  const offset = index % 7 * 24;
  const position = (center: number, low: number, room: number) => {
    const base = Math.max(low, Math.min(center, low + room));
    return Math.round(base + offset <= low + room ? base + offset : Math.max(low, base - offset));
  };
  return { width, height,
    x: position(source.x + (source.width - width) / 2, work.x, work.width - width),
    y: position(source.y + (source.height - height) / 2, work.y, work.height - height) };
}

// Reveal horizontal slices of the actual window. The upper slices reach their
// full width first, leaving a curved neck attached to the selected icon.
function animateDetail(win: BrowserWindow, target: Rectangle, icon: Point, returning: boolean, done: () => void) {
  const x = Math.min(target.x, icon.x - 12), y = Math.min(target.y, icon.y - 12);
  win.setBounds({ x, y, width: Math.max(target.x + target.width, icon.x + 12) - x,
    height: Math.max(target.y + target.height, icon.y + 12) - y });
  const started = performance.now();
  let timer: ReturnType<typeof setTimeout>;
  function frame() {
    if (win.isDestroyed()) return;
    const t = Math.min(1, (performance.now() - started) / 450);
    if (t === 1) {
      if (!returning) {
        win.setBounds(target);
        win.setShape(roundedOutline(target.width, target.height));
      }
      done();
      return;
    }
    const ease = 1 - (returning ? t : 1 - t) ** 2;
    const top = Math.round(icon.y - y - 12 + (target.y - icon.y + 12) * ease);
    const height = Math.round(24 + (target.height - 24) * ease);
    const rows: Rectangle[] = [];
    for (let dy = 0; dy < height; dy += 3) {
      const stretch = ease ** (0.7 + 2.8 * (dy / height) ** 2);
      rows.push({ x: Math.round(icon.x - x - 12 + (target.x - icon.x + 12) * stretch),
        y: top + dy, width: Math.round(24 + (target.width - 24) * stretch), height: Math.min(3, height - dy) });
    }
    win.setShape(rows);
    timer = setTimeout(frame, 16);
  }
  frame();
  return () => clearTimeout(timer);
}

export function installAgentWindows(source: BrowserWindow, origin: string,
  create: (route: string, bounds: Rectangle, show: (win: BrowserWindow) => void) => BrowserWindow,
  onExternal?: (url: string) => void) {
  let serial = 0;
  const windows = new Set<BrowserWindow>();
  source.webContents.setWindowOpenHandler(({ url }) => {
    let dest: URL;
    try {
      dest = new URL(url);
    } catch {
      return { action: 'deny' };
    }
    if (dest.origin !== origin) {
      onExternal?.(dest.href);
      return { action: 'deny' };
    }
    if (!/^\/agent\/[^/]+$/.test(dest.pathname)) return { action: 'deny' };
    const parent = source.getContentBounds();
    const work = screen.getDisplayMatching(parent).workArea;
    const bounds = detailPlacement(parent, work, serial++);
    const coordinate = (key: string, limit: number) =>
      Math.round(Math.max(0, Math.min(limit, (Number(dest.searchParams.get(key)) || 0) * source.webContents.getZoomFactor())));
    const iconAt = (rect: Rectangle) => ({ x: rect.x + coordinate('x', rect.width), y: rect.y + coordinate('y', rect.height) });
    let stopOpening: (() => void) | undefined;
    let returning = false;
    const child = create(dest.pathname + '?standalone=1', bounds, win => {
      if (process.platform === 'win32' && dest.searchParams.get('motion') !== 'off')
        stopOpening = animateDetail(win, bounds, iconAt(parent), false, () => { stopOpening = undefined; });
      win.show();
    });
    windows.add(child);
    child.webContents.ipc.on('agent-return', (event, reduceMotion) => {
      if (event.senderFrame !== child.webContents.mainFrame || !event.senderFrame.url.startsWith(origin + '/')) return;
      if (returning) return;
      returning = true;
      const target = stopOpening ? bounds : child.getBounds();
      stopOpening?.();
      if (!source.isDestroyed()) {
        if (source.isMinimized()) source.restore();
        source.showInactive();
        if (process.platform === 'win32' && !reduceMotion && dest.searchParams.get('motion') !== 'off') {
          if (child.isMaximized()) child.unmaximize();
          animateDetail(child, target, iconAt(source.getContentBounds()), true, () => child.close());
          return;
        }
      }
      child.close();
    });
    child.setAlwaysOnTop(source.isAlwaysOnTop());
    child.once('closed', () => {
      windows.delete(child);
      if (!windows.size) serial = 0;
      if (!source.isDestroyed() && source.isVisible()) source.focus();
    });
    return { action: 'deny' };
  });
}
