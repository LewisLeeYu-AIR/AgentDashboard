import { join } from 'node:path';

/**
 * shell 资源路径解析。基于本模块自身位置（dist/shell/ → 项目根 assets/），
 * 不用 app.getAppPath()：快捷方式以 `electron.exe <main.js>` 启动时它返回
 * main.js 所在目录（dist/shell），assets 解析会失败，托盘/窗口图标曾因此
 * 全部加载为空、托盘隐形（2026-11-17 排查定案）。
 */
export function assetPath(name: string): string {
  return join(import.meta.dirname, '..', '..', 'assets', name);
}
