import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makePaths } from './config.js';
import { launchLocalAgent } from './agent-launch.js';
import { startCore, type CoreHandle } from './server.js';

import type { LaunchResult, LaunchTool } from './agent-launch-contract.js';

const launchAgent = vi.fn<(tool: LaunchTool) => Promise<LaunchResult>>();
let root: string;
let core: CoreHandle;
let base: string;

beforeEach(async () => {
  launchAgent.mockReset();
  root = await mkdtemp(join(tmpdir(), 'agentdash-launch-'));
  core = await startCore({ paths: makePaths(root), providers: [], desiredPort: 0, staticDir: null, launchAgent });
  base = `http://127.0.0.1:${core.port}`;
});

afterEach(async () => {
  await core.close();
  await rm(root, { recursive: true, force: true });
});

function launch(body: unknown, origin = base) {
  return fetch(`${base}/api/agents/launch`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify(body),
  });
}

describe('Agent 启动接口', () => {
  it.each([['claude-code', 'vscode'], ['workbuddy', 'desktop'], ['antigravity', 'desktop']] as const)('接收 %s 标识并返回启动方式', async (toolId, mode) => {
    launchAgent.mockResolvedValue({ mode });
    const response = await launch({ toolId });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ mode });
    expect(launchAgent).toHaveBeenCalledExactlyOnceWith(toolId);
  });

  it('拒绝跨源、缺失来源、未知标识和自定义参数', async () => {
    expect((await launch({ toolId: 'codex' }, 'https://another.example')).status).toBe(403);
    expect((await launch({ toolId: 'codex' }, '')).status).toBe(403);
    expect((await launch({ toolId: 'hermes:profile' })).status).toBe(400);
    expect((await launch({ toolId: 'codex', args: ['--version'] })).status).toBe(400);
    expect(launchAgent).not.toHaveBeenCalled();
  });

  it('找不到安装入口时返回可读的错误', async () => {
    launchAgent.mockResolvedValue({ error: '未找到 Hermes 的可用启动入口，请检查安装状态和 PATH' });
    const response = await launch({ toolId: 'hermes' });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: '未找到 Hermes 的可用启动入口，请检查安装状态和 PATH' });
  });

  it('合并同一工具的并发请求', async () => {
    let resolve!: () => void;
    const pending = new Promise<LaunchResult>((done) => { resolve = () => done({ mode: 'terminal' }); });
    launchAgent.mockReturnValue(pending);
    const first = launch({ toolId: 'hermes' });
    await vi.waitFor(() => expect(launchAgent).toHaveBeenCalledTimes(1));
    const second = launch({ toolId: 'hermes' });
    const other = await launch({ toolId: 'unknown' });
    expect(other.status).toBe(400);
    resolve();
    const outcomes = await Promise.all([first, second]);
    expect(outcomes.map((response) => response.status)).toEqual([200, 200]);
    expect(launchAgent).toHaveBeenCalledExactlyOnceWith('hermes');
  });
});

describe('launchLocalAgent 实现', () => {
  it('非 Windows 系统直接拒绝启动，不拉起子进程', async () => {
    const run = vi.fn();
    expect(await launchLocalAgent('codex', { platform: 'linux', run }))
      .toEqual({ error: '当前系统暂不支持从仪表盘启动本机工具' });
    expect(run).not.toHaveBeenCalled();
  });

  it('剥离敏感环境变量并正确解析启动模式与缺失入口提示', async () => {
    const run = vi.fn(async () => ({ stdout: 'warning\ndesktop\n' }));
    const res = await launchLocalAgent('zcode', {
      platform: 'win32',
      env: { PATH: 'C:\\bin', WORKBUDDY_TOKEN: 'wb', AGENTDASH_QUOTA_X: 'q', ZCODE_CREDENTIAL_SECRET: 'z' },
      run,
    });
    expect(res).toEqual({ mode: 'desktop' });
    const [, args, opts] = run.mock.calls[0]!;
    expect(args.slice(0, 3)).toEqual(['-NoProfile', '-NonInteractive', '-EncodedCommand']);
    expect(opts.windowsHide).toBe(true);
    expect(opts.env).toEqual({ PATH: 'C:\\bin' });

    run.mockResolvedValueOnce({ stdout: 'unavailable\n' });
    expect(await launchLocalAgent('workbuddy', { platform: 'win32', run }))
      .toEqual({ error: '未找到 WorkBuddy 的可用桌面入口，请检查安装状态' });

    run.mockResolvedValueOnce({ stdout: 'unavailable\n' });
    expect(await launchLocalAgent('hermes', { platform: 'win32', run }))
      .toEqual({ error: '未找到 Hermes 的可用启动入口，请检查安装状态和 PATH' });
  });

  it('子进程异常或超时时吞掉本机路径细节，仅返回安全错误文案', async () => {
    const run = vi.fn(async () => { throw new Error('ENOENT C:\\Users\\private\\secret.exe'); });
    const result = await launchLocalAgent('codex', { platform: 'win32', run });
    expect(result).toEqual({ error: '无法打开 Codex，请检查本机应用或终端' });
    expect(JSON.stringify(result)).not.toContain('private');
  });
});
