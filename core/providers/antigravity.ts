import { execFile } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { devNull, homedir, tmpdir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import type { Health, UsageProvider } from '../types.js';
import { applyQuotaGroup, groupNamePattern, selectedQuotaGroup, type AntigravityQuotaGroup, type AntigravityQuotaWindow } from '../antigravity-quota.js';
import { scrubDashboardEnv } from '../config.js';
import { createPlaceholderSnapshot } from '../snapshot.js';

type Failure = { health: Exclude<Health, 'ok'>; reason: string; groups?: AntigravityQuotaGroup[] };
type QuotaResult = { health: 'ok'; groups: AntigravityQuotaGroup[] } | Failure;
type RunCli = (executable: string, args: string[], signal: AbortSignal) => Promise<string>;

const missing: Failure = { health: 'no-data', reason: '未找到 Antigravity CLI（agy）' };
const unsupported: Failure = { health: 'no-data', reason: '请更新 Antigravity CLI 以读取额度' };
const noData: Failure = { health: 'no-data', reason: 'Antigravity 未返回可读额度' };
const auth: Failure = { health: 'auth-required', reason: '请使用当前 Google 账号登录 Antigravity CLI' };
const unreachable: Failure = { health: 'unreachable', reason: 'Antigravity 额度查询失败或超时' };
const authPrompt = /authentication required|not authenticated|unauthenticated|waiting for authentication|please (?:sign|log) in/i;
// agy 内部 glog 调试行格式，如 "I1202 13:00:18.989038 1 printmode.go:410] Print mode: not authenticated, trying silent auth"
const glogLine = /^[IWEF]\d{4} \d\d:\d\d:\d\d\.\d+\s+\d+\s+\S+:\d+\]/;
// Windows 下 os.devNull 为 "\\.\nul"，agy（Go）对父目录调用 mkdir 会失败并把全部 glog 回落到 stderr。
const discardLogFile = process.platform === 'win32' ? 'NUL' : devNull;

export function hasInteractiveAuthPrompt(text: string): boolean {
  return text.split(/\r?\n/).some(line => !glogLine.test(line) && authPrompt.test(line));
}

function locateCli(): string | null {
  const windows = process.platform === 'win32';
  const filename = windows ? 'agy.exe' : 'agy';
  const standard = windows ? join(homedir(), 'AppData', 'Local', 'agy', 'bin') : join(homedir(), '.local', 'bin');
  for (const dir of [standard, ...(process.env.PATH ?? '').split(delimiter)]) {
    if (!isAbsolute(dir)) continue;
    const executable = join(dir, filename);
    try {
      accessSync(executable, constants.X_OK);
      return executable;
    } catch { /* Try the next installation directory. */ }
  }
  return null;
}

function supportsUsage(version: string): boolean {
  // Before 1.1.11 a slash command in print mode could be sent as a model prompt.
  const parts = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version.trim());
  if (!parts) return false;
  const [major, minor, patch] = parts.slice(1).map(Number);
  return major > 1 || (major === 1 && (minor > 1 || (minor === 1 && patch >= 11)));
}

const runCli: RunCli = (executable, args, signal) => new Promise((resolve, reject) => {
  let pending = '';
  let needsLogin = false;
  const child = execFile(executable, args, {
    signal, windowsHide: true, cwd: tmpdir(), env: scrubDashboardEnv(), maxBuffer: 256 * 1024, encoding: 'utf8',
  }, (error, stdout, stderr) => {
    if (needsLogin) reject(auth);
    else if (error?.code === 'ENOENT') reject(missing);
    else if (error) reject(hasInteractiveAuthPrompt(stderr) ? auth : unreachable);
    else resolve(stdout);
  });
  child.stdin?.end();
  // Some versions wait for an OAuth code even without a terminal. Never expose that prompt or its URL.
  child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
    if (needsLogin) return;
    const lines = (pending + chunk).split(/\r?\n/);
    pending = lines.pop() ?? '';
    for (const line of lines) {
      if (!glogLine.test(line) && authPrompt.test(line)) {
        needsLogin = true;
        child.kill();
        return;
      }
    }
    if (pending.length > 4096) pending = pending.slice(0, 4096);
    if (!glogLine.test(pending) && authPrompt.test(pending)) {
      needsLogin = true;
      child.kill();
    }
  });
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseWindow(bucket: Record<string, unknown>): AntigravityQuotaWindow {
  const fraction = bucket.remaining_fraction;
  const reset = bucket.reset_time;
  const resetMs = typeof reset === 'string' && /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(reset)
    ? Date.parse(reset) : NaN;
  return {
    remainingFraction: typeof fraction === 'number' && Number.isFinite(fraction) && fraction >= 0 && fraction <= 1
      ? fraction : null,
    resetsAt: Number.isFinite(resetMs) && resetMs > 0 ? new Date(resetMs).toISOString() : null,
  };
}

function parseUsage(raw: string): QuotaResult {
  let envelope: unknown;
  try { envelope = JSON.parse(raw); } catch { return noData; }
  if (!isRecord(envelope)) return noData;
  if (envelope.status === 'ERROR') {
    return typeof envelope.error === 'string' && authPrompt.test(envelope.error) ? auth : unreachable;
  }
  const command = envelope.command;
  if (envelope.status !== 'SUCCESS' || (envelope.num_turns !== undefined && envelope.num_turns !== 0)
    || !isRecord(command) || command.name !== 'usage' || !isRecord(command.data)
    || !Array.isArray(command.data.groups)) return noData;

  const groups: AntigravityQuotaGroup[] = [];
  for (const item of command.data.groups) {
    if (!isRecord(item) || typeof item.name !== 'string' || !Array.isArray(item.buckets)) continue;
    const name = item.name.trim();
    if (!groupNamePattern.test(name) || groups.some(group => group.name === name)) continue;
    const group: AntigravityQuotaGroup = { name, fiveHour: null, weekly: null };
    for (const bucket of item.buckets) {
      if (!isRecord(bucket)) continue;
      if (bucket.window === '5h') group.fiveHour = parseWindow(bucket);
      if (bucket.window === 'weekly') group.weekly = parseWindow(bucket);
    }
    if (group.fiveHour || group.weekly) groups.push(group);
  }
  if (groups.some(group => group.fiveHour?.remainingFraction != null || group.weekly?.remainingFraction != null)) {
    return { health: 'ok', groups };
  }
  return groups.some(group => group.fiveHour?.resetsAt || group.weekly?.resetsAt) ? { ...noData, groups } : noData;
}

export function createAntigravityProvider(query = readAntigravityQuota): UsageProvider {
  return {
    id: 'antigravity', label: 'Antigravity',
    async probe() { return { ok: true, credentialType: 'oauth' }; },
    async read(signal) {
      const result = await query(signal);
      const base = { ...createPlaceholderSnapshot('antigravity', 'Antigravity', 'no-data'), providerName: 'Google' };
      if (result.health !== 'ok') return { ...base, health: result.health, degraded: result.reason, quotaGroups: result.groups };
      return applyQuotaGroup({ ...base, health: 'ok', quotaGroups: result.groups }, selectedQuotaGroup(result.groups));
    },
  };
}

/** A standalone, read-only query using the current CLI account. Only normalized quota fields leave this module. */
export async function readAntigravityQuota(
  signal: AbortSignal,
  executable = locateCli(),
  run: RunCli = runCli,
): Promise<QuotaResult> {
  if (!executable) return missing;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
  try {
    if (!supportsUsage(await run(executable, ['--version'], deadline))) return unsupported;
    const output = await run(executable, [
      '--log-file', discardLogFile, '--disable-slash-commands=false', '-p', '/usage', '--output-format', 'json',
    ], deadline);
    return parseUsage(output);
  } catch (failure) {
    signal.throwIfAborted();
    return failure === auth ? auth : failure === missing ? missing : unreachable;
  }
}
