// 配置归属 core（docs/02 T14）：config.json / manual.json / runtime.json / last-known.json
// 全部落盘在 %APPDATA%/AgentDashboard/，shell 与 renderer 只通过 HTTP 读写。
import { existsSync, mkdirSync, readFileSync, rmSync, renameSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import type { AppSettings, RuntimeInfo } from './types.js';
import { isAppSettings } from './guards.js';

/** 过滤仪表盘专用及凭据环境变量，避免在拉起外部 CLI / 工具子进程时意外透传 */
export function scrubDashboardEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(source).filter(([name]) => !/^(?:AGENTDASH_|WORKBUDDY_|ZCODE_CREDENTIAL_SECRET$)/i.test(name)),
  );
}

/** 数据目录：优先 AGENTDASH_DATA_DIR，否则 %APPDATA%/AgentDashboard（非 Windows 回退 ~/.config/AgentDashboard） */
export function dataDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env['AGENTDASH_DATA_DIR']?.trim();
  const dir = override ? resolve(override) : resolve(env['APPDATA'] ?? join(homedir(), '.config'), 'AgentDashboard');
  if (dir.includes('..')) throw new Error('invalid data dir path');
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return dir;
}

export interface CorePaths {
  dir: string;
  config: string;
  manual: string;
  runtime: string;
  lastKnown: string;
  history: string;
  /** 积分 MCP 服务定义（stdio / http） */
  mcp: string;
  /** 积分基线（本期已用 = 累计 - 基线）；只含数字与时间戳 */
  credits: string;
}

export function makePaths(dir: string): CorePaths {
  const root = resolve(dir);
  if (root.includes('..')) throw new Error('invalid data dir');
  if (!existsSync(root)) mkdirSync(root, { recursive: true });
  return {
    dir: root,
    config: join(root, 'config.json'),
    manual: join(root, 'manual.json'),
    runtime: join(root, 'runtime.json'),
    lastKnown: join(root, 'last-known.json'),
    history: join(root, 'history.json'),
    mcp: join(root, 'mcp.json'),
    credits: join(root, 'credits.json'),
  };
}

export function defaultPaths(): CorePaths {
  return makePaths(dataDir());
}

/** 原子写：先写 .tmp 再 rename，避免半截文件 */
export function writeFileAtomic(file: string, text: string): void {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, text, 'utf8');
  renameSync(tmp, file);
}

export function defaultSettings(): AppSettings {
  return {
    startupMode: 'tray',
    autostart: false,
    displayMode: 'window',
    alwaysOnTop: false,
    refreshIntervalSec: 60,
    balanceThresholds: {},
    tokenCounterPeriod: 'auto',
  };
}

export interface SettingsLoad {
  settings: AppSettings;
  /** config.json 存在但不可用（读不了、JSON 非法、不符合契约）时的说明；null 表示正常 */
  error: string | null;
}

/**
 * 读取设置。文件不存在 = 首次启动，用默认值。
 * 文件存在但不可用时同样回退默认值，但原文件改名保留（不被后续保存覆盖）并如实报告，
 * 不静默重置——否则额度来源、积分绑定会在下一次保存设置时永久丢失。
 */
export function loadSettingsReport(paths: CorePaths): SettingsLoad {
  let text: string;
  try {
    text = readFileSync(paths.config, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { settings: defaultSettings(), error: null };
    return unusable(paths, `config.json 无法读取（${(err as NodeJS.ErrnoException).code ?? '读取失败'}）`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return unusable(paths, 'config.json 不是合法 JSON');
  }
  if (!isAppSettings(raw)) return unusable(paths, 'config.json 不符合设置契约');
  return { settings: raw, error: null };
}

/** 不可用的配置改名留底；改不了名时原文件留在原位，说明里如实告知 */
function unusable(paths: CorePaths, reason: string): SettingsLoad {
  const backup = `${paths.config}.corrupt-${Date.now()}`;
  try {
    renameSync(paths.config, backup);
  } catch {
    return { settings: defaultSettings(), error: `${reason}，已改用默认设置；原文件未能备份，保存设置会覆盖它` };
  }
  return { settings: defaultSettings(), error: `${reason}，已改用默认设置；原文件保留为 ${basename(backup)}` };
}

export function loadSettings(paths: CorePaths): AppSettings {
  return loadSettingsReport(paths).settings;
}

export function saveSettings(paths: CorePaths, settings: AppSettings): void {
  writeFileAtomic(paths.config, `${JSON.stringify(settings, null, 2)}\n`);
}

// ── runtime.json：core 实例信息（instanceId 每次启动重新生成）───────────

export function newRuntime(port: number): RuntimeInfo {
  return { instanceId: randomUUID(), startedAt: new Date().toISOString(), port };
}

export function saveRuntime(paths: CorePaths, info: RuntimeInfo): void {
  writeFileAtomic(paths.runtime, `${JSON.stringify(info, null, 2)}\n`);
}

export function clearRuntime(paths: CorePaths): void {
  try {
    rmSync(paths.runtime, { force: true });
  } catch {
    // 不存在即无需清理
  }
}
