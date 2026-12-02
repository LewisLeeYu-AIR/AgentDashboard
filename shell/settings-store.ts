// 设置转发层（docs/02 T14）：shell 不落盘，只通过 core 的 HTTP 接口读写。
// 设置的编辑 UI 在 renderer 设置页（同源请求 PUT /api/settings），
// shell 只负责读取以同步桌面行为（开机自启、窗口置顶）。
import type { AppSettings } from '../core/types.js';

export async function getSettings(port: number): Promise<AppSettings | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/settings`);
    if (!res.ok) return null;
    return (await res.json()) as AppSettings;
  } catch {
    return null;
  }
}

export async function rememberCloseAction(port: number, choice: 'tray' | 'quit'): Promise<void> {
  const response = await fetch(`http://127.0.0.1:${port}/api/settings/close-action`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(choice),
  });
  if (!response.ok) throw new Error('关闭偏好未保存');
}

/** 托盘「立即刷新」：绕过 TTL 与退避（docs/02 §6） */
export async function triggerRefresh(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/refresh`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    });
    return res.ok;
  } catch {
    return false;
  }
}
