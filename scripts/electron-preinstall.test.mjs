import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  downloadNotice, electronInstallScript, ensureElectron, failureHint, isElectronInstalled,
} from './electron-preinstall.mjs';

const tmp = mkdtempSync(join(tmpdir(), 'agentdash-preinstall-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** 造一个假的 electron 包目录：installed=true 时带上 install.js 用来判断「已安装」的两个文件 */
function fakePackage(name, installed) {
  const pkg = join(tmp, name);
  mkdirSync(pkg, { recursive: true });
  const script = join(pkg, 'install.js');
  writeFileSync(script, '');
  if (installed) {
    writeFileSync(join(pkg, 'path.txt'), 'electron.exe');
    mkdirSync(join(pkg, 'dist'), { recursive: true });
    writeFileSync(join(pkg, 'dist', 'version'), '45.2.1');
  }
  return script;
}

describe('scripts/electron-preinstall.mjs', () => {
  it('安装脚本指向 electron 包内的 install.js，且依赖安装后真实存在', () => {
    const script = electronInstallScript(root);
    expect(script).toBe(join(root, 'node_modules', 'electron', 'install.js'));
    // electron 若调整包内布局，这里先失败，提醒同步更新包装脚本
    expect(existsSync(script)).toBe(true);
  });

  it('isElectronInstalled 只看 install.js 用来判断已安装的两个文件', () => {
    expect(isElectronInstalled(fakePackage('has-binary', true))).toBe(true);
    expect(isElectronInstalled(fakePackage('no-binary', false))).toBe(false);
  });

  it('已安装时静默退出 0，不输出任何提示', () => {
    const log = vi.fn();
    expect(ensureElectron(fakePackage('ok', true), () => ({ status: 0 }), log, {})).toBe(0);
    expect(log).not.toHaveBeenCalled();
  });

  it('首次下载成功时只输出下载说明：来源与镜像用法', () => {
    const log = vi.fn();
    expect(ensureElectron(fakePackage('fresh', false), () => ({ status: 0 }), log, {})).toBe(0);
    const notice = downloadNotice({});
    expect(log.mock.calls).toEqual([[notice]]);
    expect(notice).toContain('GitHub Releases');
    expect(notice).toContain('Ctrl+C');
    expect(notice).toContain('ELECTRON_MIRROR');
  });

  it('已设置 ELECTRON_MIRROR 时，下载说明写明来自镜像，且不再重复提示镜像用法', () => {
    const log = vi.fn();
    const run = () => ({ status: 0 });
    expect(ensureElectron(fakePackage('mirror', false), run, log, { ELECTRON_MIRROR: 'https://mirror.example/electron/' })).toBe(0);
    const text = log.mock.calls.flat().join('\n');
    expect(text).toContain('正在从镜像下载');
    expect(text).not.toContain('GitHub Releases');
    expect(text).not.toContain('Ctrl+C');
  });

  it('下载失败时保留原退出码，并给出镜像与代理两种设置方法', () => {
    const log = vi.fn();
    expect(ensureElectron(fakePackage('fail', true), () => ({ status: 7 }), log)).toBe(7);
    const text = log.mock.calls.flat().join('\n');
    expect(text).toContain('退出码 7');
    expect(text).toContain('ELECTRON_MIRROR');
    expect(text).toContain('ELECTRON_GET_USE_PROXY');
    expect(text).toContain('checksums.json');
  });

  it('安装进程被信号终止（无退出码）时按 1 退出', () => {
    const log = vi.fn();
    expect(ensureElectron(fakePackage('signal', true), () => ({ status: null, signal: 'SIGTERM' }), log)).toBe(1);
    expect(log).toHaveBeenCalledWith(failureHint(1));
  });

  it('依赖尚未安装时提示先执行 npm install，不调用安装脚本', () => {
    const log = vi.fn();
    const run = vi.fn();
    expect(ensureElectron(join(tmp, 'missing', 'install.js'), run, log)).toBe(1);
    expect(run).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toContain('npm install');
  });
});
