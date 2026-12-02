// 托盘（docs/02 §8）：菜单 = 打开仪表盘 / 立即刷新 / 设置 / 退出。
// 托盘的退出项直接退出，独立于主窗口的关闭偏好。
import { Menu, Tray, app, nativeImage, nativeTheme, type NativeImage } from 'electron';
import { assetPath } from './assets.js';

export interface TrayCallbacks {
  openDashboard(): void;
  openSettings(): void;
  refresh(): void;
  quit(): void;
  /** 系统明暗变化时同步窗口 / 任务栏图标；托盘图标本身由本模块直接更新。 */
  onSystemThemeChange?(icon: NativeImage): void;
}

/** 应用 / 窗口 / 任务栏图标：随系统明暗选择深底或浅底版本。 */
export function loadAppIcon() {
  const name = nativeTheme.shouldUseDarkColors ? 'icon.png' : 'icon-light-512.png';
  const icon = nativeImage.createFromPath(assetPath(name));
  return icon.isEmpty() ? nativeImage.createFromPath(assetPath('icon.png')) : icon;
}

/** 托盘在 16px 系统尺寸下使用 32px 位图，窗口图标保留 256px；底色随系统主题切换 */
function loadTrayIcon() {
  const name = nativeTheme.shouldUseDarkColors ? 'tray.png' : 'tray-light.png';
  const icon = nativeImage.createFromPath(assetPath(name));
  return icon.isEmpty() ? loadAppIcon() : icon;
}

export function createTray(callbacks: TrayCallbacks): Tray {
  const icon = loadTrayIcon();
  if (icon.isEmpty()) {
    // 空图像托盘在 Windows 上不可见且无点击目标，必须让失败显形
    console.warn('[shell] 托盘图标加载为空：assets 解析失败，托盘将不可见');
  }
  const tray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon);
  tray.setToolTip('Agent 用量额度仪表盘');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '打开仪表盘', click: () => callbacks.openDashboard() },
      { label: '立即刷新', click: () => callbacks.refresh() },
      { label: '设置', click: () => callbacks.openSettings() },
      { type: 'separator' },
      { label: '退出', click: () => callbacks.quit() },
    ]),
  );
  // 系统明暗切换时即时换图；tray 是 main.ts 模块级单例，退出时统一移除监听
  const onThemeUpdate = () => {
    const next = loadTrayIcon();
    if (!next.isEmpty()) tray.setImage(next);
    callbacks.onSystemThemeChange?.(loadAppIcon());
  };
  nativeTheme.on('updated', onThemeUpdate);
  app.once('will-quit', () => nativeTheme.removeListener('updated', onThemeUpdate));
  return tray;
}
