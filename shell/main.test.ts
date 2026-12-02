import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultSettings } from '../core/config.js';
import type { TrayCallbacks } from './tray.js';

const desktop = vi.hoisted(() => {
  const events = new Map<string, (...args: any[]) => void>();
  const windows: any[] = [];
  return {
    events, windows,
    app: {
      requestSingleInstanceLock: vi.fn(() => true), whenReady: vi.fn(async () => {}),
      on: vi.fn((name, callback) => events.set(name, callback)),
      getAppPath: vi.fn(() => '.'), setLoginItemSettings: vi.fn(), quit: vi.fn(),
      setName: vi.fn(), setPath: vi.fn(), getPath: vi.fn(() => 'C:\\Users\\test\\AppData\\Roaming'),
    },
    BrowserWindow: vi.fn(function (options) {
      const win = {
        options, loadURL: vi.fn(), once: vi.fn(), on: vi.fn(),
        show: vi.fn(), hide: vi.fn(), focus: vi.fn(), close: vi.fn(),
        isDestroyed: vi.fn(() => false), isMinimized: vi.fn(() => false), setAlwaysOnTop: vi.fn(), setIcon: vi.fn(),
        webContents: { on: vi.fn(), send: vi.fn(), setWindowOpenHandler: vi.fn() },
      };
      windows.push(win);
      return win;
    }),
    dialog: vi.fn(), remember: vi.fn(), openExternal: vi.fn(async () => {}), getSettings: vi.fn(), createTray: vi.fn(() => ({})),
  };
});

vi.mock('electron', () => ({ app: desktop.app, BrowserWindow: desktop.BrowserWindow,
  ipcMain: { on: vi.fn() }, dialog: { showMessageBox: desktop.dialog }, shell: { openExternal: desktop.openExternal } }));
vi.mock('./folder-window.js', () => ({ restorePlacement: () => ({ bounds: { width: 860, height: 680 } }),
  trackFolderWindow: vi.fn(), installFolderControls: vi.fn() }));
vi.mock('../core/server.js', () => ({ startCore: async () => ({ port: 12345, runtime: { instanceId: 'test' }, close: async () => {} }) }));
vi.mock('./settings-store.js', () => ({ getSettings: desktop.getSettings, rememberCloseAction: desktop.remember, triggerRefresh: async () => true }));
vi.mock('./tray.js', () => ({ createTray: desktop.createTray, loadAppIcon: vi.fn(() => 'app-icon') }));

async function boot(): Promise<TrayCallbacks> {
  await import('./main.js');
  await vi.waitFor(() => expect(desktop.getSettings).toHaveBeenCalledTimes(2));
  return desktop.createTray.mock.calls[0][0] as TrayCallbacks;
}

const originalArgv = process.argv;
afterEach(() => { process.argv = originalArgv; });
beforeEach(() => {
  process.argv = [...originalArgv, '--login-start'];
  vi.resetModules();
  vi.clearAllMocks();
  desktop.events.clear();
  desktop.windows.length = 0;
  desktop.getSettings.mockResolvedValue(defaultSettings());
});

describe('folder window', () => {
  async function manualLaunch() {
    process.argv = originalArgv;
    await boot();
    const win = desktop.windows[0];
    const onClose = win.on.mock.calls.find(([name]: [string]) => name === 'close')[1];
    return { win, close: () => onClose({ preventDefault() {} }) };
  }

  it('opens directly on manual launch and only remembers a confirmed choice', async () => {
    const { win, close } = await manualLaunch();
    desktop.dialog.mockResolvedValueOnce({ response: 2 }).mockResolvedValueOnce({ response: 0 });
    close();
    await vi.waitFor(() => expect(desktop.dialog).toHaveBeenCalledTimes(1));
    expect(win.hide).not.toHaveBeenCalled();
    expect(desktop.remember).not.toHaveBeenCalled();
    close();
    await vi.waitFor(() => expect(win.hide).toHaveBeenCalledOnce());
    expect(desktop.remember).toHaveBeenCalledWith(12345, 'tray');
  });

  it('uses the current exit preference without opening another dialog', async () => {
    const { close } = await manualLaunch();
    desktop.getSettings.mockResolvedValue({ ...defaultSettings(), closeAction: 'quit' });
    close();
    await vi.waitFor(() => expect(desktop.app.quit).toHaveBeenCalledOnce());
    expect(desktop.dialog).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform !== 'win32')('offers startup once, including when the tray opens the first window', async () => {
    const tray = await boot();
    expect(desktop.windows).toHaveLength(0);
    await tray.openDashboard();
    const first = desktop.windows[0];
    expect(first.loadURL).toHaveBeenCalledWith('http://127.0.0.1:12345/?folder-startup=1');

    await tray.openDashboard();
    expect(first.show).not.toHaveBeenCalled();
    const ready = first.once.mock.calls.find(([name]: [string]) => name === 'ready-to-show')[1];
    ready();
    expect(first.show).toHaveBeenCalledOnce();
    expect(first.webContents.send).toHaveBeenCalledWith('folder-startup-show');

    await tray.openDashboard();
    expect(first.show).toHaveBeenCalledTimes(2);
    expect(first.webContents.send).toHaveBeenCalledOnce();

    const closed = first.on.mock.calls.find(([name]: [string]) => name === 'closed')[1];
    closed();
    await tray.openDashboard();
    expect(desktop.windows[1].loadURL).toHaveBeenCalledWith('http://127.0.0.1:12345/');
  });
});

describe('显示方式实际消费', () => {
  it('托盘打开时 browser 使用默认浏览器，不创建桌面主窗', async () => {
    const tray = await boot();
    desktop.getSettings.mockResolvedValue({ ...defaultSettings(), displayMode: 'browser' });
    await tray.openDashboard();
    expect(desktop.openExternal).toHaveBeenCalledWith('http://127.0.0.1:12345/');
    expect(desktop.BrowserWindow).not.toHaveBeenCalled();
  });

  it('每次打开重读设置，切回 window 后创建窗口并应用置顶', async () => {
    const tray = await boot();
    desktop.getSettings.mockResolvedValue({ ...defaultSettings(), displayMode: 'browser' });
    await tray.openDashboard();
    desktop.getSettings.mockResolvedValue({ ...defaultSettings(), alwaysOnTop: true });
    await tray.openDashboard();
    expect(desktop.BrowserWindow).toHaveBeenCalledTimes(1);
    expect(desktop.windows[0].setAlwaysOnTop).toHaveBeenCalledWith(true);
    const query = process.platform === 'win32' ? '?folder-startup=1' : '';
    expect(desktop.windows[0].loadURL).toHaveBeenCalledWith(`http://127.0.0.1:12345/${query}`);
  });

  it('窗口图标随系统主题切换', async () => {
    const tray = await boot();
    await tray.openDashboard();
    const win = desktop.windows[0];
    expect(desktop.BrowserWindow.mock.calls[0][0].icon).toBe('app-icon');
    tray.onSystemThemeChange?.('app-icon-light' as never);
    expect(win.setIcon).toHaveBeenCalledWith('app-icon-light');
  });

  it('第二实例唤起同样遵循浏览器设置', async () => {
    await boot();
    desktop.getSettings.mockResolvedValue({ ...defaultSettings(), displayMode: 'browser' });
    desktop.events.get('second-instance')!();
    await vi.waitFor(() => expect(desktop.openExternal).toHaveBeenCalled());
    expect(desktop.BrowserWindow).not.toHaveBeenCalled();
  });

  it('manual 启动使用保存的 browser 设置', async () => {
    desktop.getSettings.mockResolvedValue({ ...defaultSettings(), startupMode: 'manual', displayMode: 'browser' });
    await boot();
    await vi.waitFor(() => expect(desktop.openExternal).toHaveBeenCalled());
    expect(desktop.BrowserWindow).not.toHaveBeenCalled();
  });

  it('设置窗返回仪表盘时也使用当前显示方式', async () => {
    const tray = await boot();
    tray.openSettings();
    desktop.getSettings.mockResolvedValue({ ...defaultSettings(), displayMode: 'browser' });
    const win = desktop.windows[0];
    const navigate = win.webContents.on.mock.calls.find(([event]: [string]) => event === 'will-navigate')[1];
    const event = { preventDefault: vi.fn() };
    navigate(event, 'http://127.0.0.1:12345/');
    await vi.waitFor(() => expect(desktop.openExternal).toHaveBeenCalled());
    expect(event.preventDefault).toHaveBeenCalled();
    expect(win.close).toHaveBeenCalled();
  });
});

describe('应用身份一致性与外链安全打开', () => {
  it('在 requestSingleInstanceLock 之前固定应用名称与 userData，支持 AGENTDASH_DATA_DIR 隔离', async () => {
    const mod = await import('./main.js');
    await vi.waitFor(() => expect(desktop.getSettings).toHaveBeenCalledTimes(2));
    expect(desktop.app.setName).toHaveBeenCalledWith('AgentDashboard');
    expect(desktop.app.setPath).toHaveBeenCalledWith('userData', expect.stringContaining('agent-dashboard'));
    expect(desktop.app.setPath.mock.invocationCallOrder[0])
      .toBeLessThan(desktop.app.requestSingleInstanceLock.mock.invocationCallOrder[0]);

    expect(mod.resolveShellUserDataDir({ AGENTDASH_DATA_DIR: 'C:\\temp\\isolated-data' }))
      .toContain('electron-user-data');
    expect(mod.resolveShellUserDataDir({}, 'C:\\Users\\demo\\AppData\\Roaming'))
      .toContain('agent-dashboard');
  });

  it('openSafeExternalUrl 仅放行纯 https 外链，拒绝 http / file / 带凭据与非法地址', async () => {
    const mod = await import('./main.js');
    await vi.waitFor(() => expect(desktop.getSettings).toHaveBeenCalledTimes(2));
    desktop.openExternal.mockClear();

    expect(mod.openSafeExternalUrl('https://aihot.news/items/abc')).toBe(true);
    expect(desktop.openExternal).toHaveBeenCalledWith('https://aihot.news/items/abc');

    desktop.openExternal.mockClear();
    expect(mod.openSafeExternalUrl('http://example.com')).toBe(false);
    expect(mod.openSafeExternalUrl('file:///C:/Windows/win.ini')).toBe(false);
    expect(mod.openSafeExternalUrl('https://user:pass@example.com')).toBe(false);
    expect(mod.openSafeExternalUrl('invalid-url')).toBe(false);
    expect(desktop.openExternal).not.toHaveBeenCalled();
  });
});
