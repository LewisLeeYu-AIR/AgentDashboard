// Electron 主进程（docs/02 §8）：
// - 进程内启动 core（T13：进程间只走 127.0.0.1 HTTP，无 IPC 数据通道）
// - 单实例：二次启动直接唤起已有窗口
import { app, BrowserWindow, dialog, shell, type BrowserWindowConstructorOptions, type Tray } from 'electron';
import { join, resolve } from 'node:path';
import { roundedOutline, installAgentWindows } from './agent-window.js';
import { installFolderControls, restorePlacement, trackFolderWindow } from './folder-window.js';
import type { AppSettings } from '../core/types.js';
import { startCore, type CoreHandle } from '../core/server.js';
import { createTray, loadAppIcon } from './tray.js';
import { getSettings, rememberCloseAction, triggerRefresh } from './settings-store.js';

let core: CoreHandle | null = null;
let tray: Tray | null = null;
let mainWin: BrowserWindow | null = null;
let mainWindowReady = false;
let folderStartupOffered = false;
let settingsWin: BrowserWindow | null = null;
let quitting = false;
let balloonShown = false;
let handlingClose = false;

/**
 * 统一应用身份与 userData 路径，必须在 requestSingleInstanceLock() 之前调用：
 * - 快捷方式 / 开机自启以文件参数启动 main.js 时，Electron 找不到 package.json 会退化成 "Electron"，
 *   导致与 npm start 分裂成两套 userData 与两把单实例锁；
 * - 设置 AGENTDASH_DATA_DIR 时，把 Electron userData 一并收进隔离目录，避免验收/测试污染真实配置。
 */
export function resolveShellUserDataDir(env: NodeJS.ProcessEnv = process.env, appDataDir?: string): string {
  const override = env['AGENTDASH_DATA_DIR']?.trim();
  if (override) return join(resolve(override), 'electron-user-data');
  const base = appDataDir ?? (typeof app.getPath === 'function' ? app.getPath('appData') : env['APPDATA'] ?? '.');
  return join(base, 'agent-dashboard');
}

function configureAppIdentity(): void {
  if (typeof app.setName === 'function') app.setName('AgentDashboard');
  if (typeof app.setPath === 'function') app.setPath('userData', resolveShellUserDataDir());
}

configureAppIdentity();

// ── 单实例锁：拿不到说明已有实例，立即退出 ───────────────────────────────
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    console.log('[shell] 二次启动：唤起已有窗口');
    void showMainWindow();
  });
  void app.whenReady().then(bootstrap);
}

async function bootstrap(): Promise<void> {
  core = await startCore();
  console.log(`[shell] core 就绪 http://127.0.0.1:${core.port} (instanceId ${core.runtime.instanceId})`);

  tray = createTray({
    openDashboard: showMainWindow,
    openSettings: showSettingsWindow,
    refresh: () => {
      void triggerRefresh(core!.port).then((ok) => console.log(`[shell] 手动刷新 ${ok ? '成功' : '失败'}`));
    },
    quit: () => app.quit(),
    onSystemThemeChange: (icon) => {
      for (const win of [mainWin, settingsWin]) {
        if (win && !win.isDestroyed()) win.setIcon(icon);
      }
    },
  });

  await syncDesktopBehavior();

  const settings = await getSettings(core.port);
  if (!process.argv.includes('--login-start') || settings?.startupMode === 'manual') await showMainWindow(settings);

  if (process.env['AGENTDASH_SHELL_SMOKE'] === '1') runSmokeTest();
}

// ── 窗口管理 ─────────────────────────────────────────────────────────────

async function showMainWindow(savedSettings?: AppSettings | null): Promise<void> {
  if (!core) return;
  const settings = savedSettings ?? await getSettings(core.port);
  if (settings?.displayMode === 'browser') {
    mainWin?.hide();
    await shell.openExternal(`http://127.0.0.1:${core.port}/`).catch(() => {
      console.error('[shell] 无法打开默认浏览器');
    });
    return;
  }
  if (mainWin === null || mainWin.isDestroyed()) {
    const { bounds, maximized } = restorePlacement();
    const win = mainWin = createWindow('/', bounds, (readyWin) => {
      mainWindowReady = true;
      if (maximized) readyWin.maximize();
      readyWin.show();
    });
    trackFolderWindow(win);
    if (process.platform === 'win32') installFolderControls(win, `http://127.0.0.1:${core.port}`);
    win.on('close', (event) => {
      if (quitting) return;
      event.preventDefault();
      void closeFolder(win);
    });
    mainWin.on('closed', () => {
      mainWin = null;
      mainWindowReady = false;
    });
  } else if (mainWindowReady) {
    if (mainWin.isMinimized()) mainWin.restore();
    mainWin.show();
    mainWin.focus();
  }
  mainWin.setAlwaysOnTop(settings?.alwaysOnTop === true);
}

async function closeFolder(win: BrowserWindow) {
  if (handlingClose || !core) return;
  handlingClose = true;
  try {
    const settings = await getSettings(core.port);
    if (!settings) throw new Error('读取失败');
    let action = settings.closeAction;
    if (!action || action === 'ask') {
      const { response } = await dialog.showMessageBox(win, {
        type: 'question', message: '关闭窗口时', detail: '你的选择会被记住，之后可在设置中修改。',
        buttons: ['收进系统托盘', '退出应用', '取消'], defaultId: 0, cancelId: 2, noLink: true,
      });
      if (response === 2 || quitting || win.isDestroyed()) return;
      action = response === 0 ? 'tray' : 'quit';
      await rememberCloseAction(core.port, action);
    }
    if (quitting || win.isDestroyed()) return;
    if (action === 'quit') app.quit();
    else { win.hide(); showTrayBalloonOnce(); }
  } catch {
    if (!quitting && !win.isDestroyed()) await dialog.showMessageBox(win, {
      type: 'error', message: '无法读取或保存关闭偏好，请重试。', buttons: ['确定'],
    });
  } finally { handlingClose = false; }
}

function showSettingsWindow(): void {
  if (settingsWin !== null && !settingsWin.isDestroyed()) {
    settingsWin.show();
    settingsWin.focus();
    return;
  }
  // 设置窗 720×640，与主窗共享同一 renderer 构建，路由 /settings（docs/02 §8）
  settingsWin = createWindow('/settings', { width: 720, height: 640, minWidth: 720, minHeight: 640 });
  settingsWin.on('closed', () => {
    settingsWin = null;
    // 设置窗关闭时同步：自启开关与置顶可能在页内被修改过
    void syncDesktopBehavior();
  });
}

/** 仅允许经系统浏览器打开合法且不含内嵌凭据的 https 外链 */
export function openSafeExternalUrl(rawUrl: string): boolean {
  try {
    const dest = new URL(rawUrl);
    if (dest.protocol !== 'https:' || dest.username || dest.password) return false;
    void shell.openExternal(dest.href).catch(() => {
      console.error('[shell] 无法打开外部链接');
    });
    return true;
  } catch {
    return false;
  }
}

function createWindow(
  route: string,
  bounds: BrowserWindowConstructorOptions,
  onShow?: (win: BrowserWindow) => void,
): BrowserWindow {
  const detail = route.startsWith('/agent/');
  const folder = (route === '/' || detail) && process.platform === 'win32';
  const folderStartup = folder && !detail && !folderStartupOffered;
  if (folderStartup) folderStartupOffered = true;
  const win = new BrowserWindow({
    ...bounds,
    ...(folder && {
      frame: false, transparent: true, backgroundColor: '#00000000',
      thickFrame: false, roundedCorners: false, hasShadow: false, accentColor: false,
      autoHideMenuBar: true,
    }),
    show: false,
    title: 'Agent 用量额度仪表盘',
    icon: loadAppIcon(),
    webPreferences: {
      // 渲染层是同源 HTTP 页面，显式开启隔离与沙箱
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      ...(folder && { preload: join(import.meta.dirname, 'folder-preload.cjs') }),
    },
  });
  const base = `http://127.0.0.1:${core?.port ?? 0}`;
  if (route === '/') installAgentWindows(win, base, (path, placement, show) =>
    createWindow(path, { ...placement, minWidth: Math.min(540, placement.width), minHeight: Math.min(560, placement.height) }, show),
    openSafeExternalUrl);
  else win.webContents.setWindowOpenHandler(({ url }) => {
    openSafeExternalUrl(url);
    return { action: 'deny' };
  });
  if (folder && detail) {
    installFolderControls(win, base);
    const shape = () => {
      if (win.isDestroyed() || win.isMinimized()) return;
      const [w, h] = win.getSize();
      win.setShape(win.isMaximized() ? [] : roundedOutline(w, h));
    };
    win.on('resize', shape);
    win.on('maximize', shape);
    win.on('unmaximize', shape);
    shape();
  }
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(base + '/')) {
      event.preventDefault();
    } else if (url === `${base}/settings` && route !== '/settings') {
      event.preventDefault();
      showSettingsWindow();
    } else if (url === `${base}/` && route === '/settings') {
      event.preventDefault();
      win.close();
      void showMainWindow();
    }
  });
  if (onShow && folder && detail) {
    let rendered = false;
    let ready = false;
    let shown = false;
    const show = () => {
      if (shown || !ready || win.isDestroyed()) return;
      shown = true;
      onShow(win);
    };
    const onRendered = (event: Electron.IpcMainEvent) => {
      if (event.senderFrame !== win.webContents.mainFrame) return;
      win.webContents.ipc.off('agent-rendered', onRendered);
      rendered = true;
      show();
    };
    win.webContents.ipc.on('agent-rendered', onRendered);
    win.once('ready-to-show', () => {
      ready = true;
      if (rendered) show();
      else setTimeout(show, 1500);
    });
  } else win.once('ready-to-show', () => {
    if (onShow) onShow(win);
    else win.show();
    if (folderStartup) win.webContents.send('folder-startup-show');
  });
  const url = new URL(route, base);
  if (folderStartup) url.searchParams.set('folder-startup', '1');
  void win.loadURL(url.href);
  return win;
}

/** 首次收托盘时提示一次「还在后台运行」（docs/02 §8） */
function showTrayBalloonOnce(): void {
  if (balloonShown || !tray) return;
  balloonShown = true;
  if (process.platform === 'win32' && typeof tray.displayBalloon === 'function') {
    tray.displayBalloon({
      iconType: 'info',
      title: 'Agent 用量额度仪表盘',
      content: '窗口已收进托盘，程序仍在后台运行。退出请使用托盘菜单。',
    });
  }
}

/** 按 /api/settings 同步桌面行为（配置只由 core 落盘，shell 不写第二份） */
async function syncDesktopBehavior(): Promise<void> {
  if (!core) return;
  try {
    const settings = await getSettings(core.port);
    if (settings === null) return;
    app.setLoginItemSettings({ openAtLogin: settings.autostart === true,
      args: [...(app.isPackaged ? [] : [`"${join(import.meta.dirname, 'main.js')}"`]), '--login-start'] });
    if (mainWin && !mainWin.isDestroyed()) mainWin.setAlwaysOnTop(settings.alwaysOnTop === true);
  } catch {
    console.error('[shell] 同步开机自启或窗口置顶失败');
  }
}

// ── 生命周期 ─────────────────────────────────────────────────────────────

app.on('before-quit', () => {
  quitting = true;
  if (settingsWin && !settingsWin.isDestroyed()) void syncDesktopBehavior();
});

app.on('window-all-closed', () => {
  // 全部窗口关闭 ≠ 退出：默认常驻托盘（docs/02 §8）
});

app.on('will-quit', () => {
  void core?.close();
});

// ── 冒烟模式：AGENTDASH_SHELL_SMOKE=1 时自动开窗并退出，验证主链路 ──────

function runSmokeTest(): void {
  console.log('[shell] 冒烟模式：开窗 → 隐藏至托盘 → 退出');
  void showMainWindow();
  setTimeout(() => {
    mainWin?.hide();
    setTimeout(() => {
      const alive = mainWin !== null && !mainWin.isDestroyed();
      console.log(`[shell] 进程存活=${alive} 窗口隐藏=${mainWin?.isVisible() === false}`);
      console.log('[shell] 冒烟完成');
      app.quit();
    }, 500);
  }, 800);
}
