// 确保 Electron 二进制就位（npm start 与 npm run install:electron 共用）：
//   - 调用 electron 包自带的 install.js，即 install-electron 命令本身；已安装时它只做本地校验，不联网
//   - 需要下载时先说明正在下载什么、网络受限时如何换镜像
//   - 失败时补充中文原因与镜像 / 代理设置方法，再以同样的非零码退出
//     （直接运行 install-electron 只会打印 TypeError: fetch failed，首次使用者看不出下一步该做什么）
// 不经 shell 启动：直接用当前 Node 执行脚本文件。
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** electron 包自带的安装脚本（package.json 中 install-electron 命令指向的文件） */
export function electronInstallScript(root) {
  return join(root, 'node_modules', 'electron', 'install.js');
}

/** 二进制是否已落盘：install.js 用同样这两个文件判断「已安装、无需联网」 */
export function isElectronInstalled(script) {
  const pkgDir = dirname(script);
  return existsSync(join(pkgDir, 'path.txt')) && existsSync(join(pkgDir, 'dist', 'version'));
}

/** 需要下载时的提示：下载可能很慢甚至长时间无进度，不必等到失败才知道可以换镜像 */
export function downloadNotice(env = process.env) {
  const fromMirror = Boolean(env.ELECTRON_MIRROR);
  return [
    `• Electron 二进制尚未就位，正在从${fromMirror ? '镜像' : ' GitHub Releases '}下载（约 250 MB）；之后的启动不再下载。`,
    ...(fromMirror ? [] : [
      '  网络受限、长时间无进度时可按 Ctrl+C 中断，设置镜像后重试：',
      '  PowerShell:  $env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"',
    ]),
  ].join('\n');
}

/** 下载失败时补充的中文提示 */
export function failureHint(exitCode) {
  return [
    '',
    `✗ Electron 二进制下载失败（install-electron 退出码 ${exitCode}）。`,
    '  常见原因：当前网络无法直连 GitHub Releases，或代理不可用。',
    '  任选一种方式设置后重新执行 npm start：',
    '    1) 使用镜像（下载内容仍按 electron 包内置的 checksums.json 校验）',
    '       PowerShell:  $env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"',
    '       CMD:         set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/',
    '    2) 已配置 HTTP_PROXY / HTTPS_PROXY 代理时，让下载走代理',
    '       PowerShell:  $env:ELECTRON_GET_USE_PROXY = "true"',
    '       （Node 22.21+ / 24 也可改设 NODE_USE_ENV_PROXY=1）',
  ].join('\n');
}

/**
 * 返回应使用的进程退出码：0 表示已就位或安装成功。
 * run 负责真正执行安装脚本并返回 spawnSync 形式的结果，便于单测注入。
 */
export function ensureElectron(script, run, log = console.error, env = process.env) {
  if (!existsSync(script)) {
    log('✗ 未找到 Electron 依赖：请先在项目目录执行 npm install');
    return 1;
  }
  if (!isElectronInstalled(script)) log(downloadNotice(env));
  const result = run();
  if (result.status === 0) return 0;
  const code = Number.isInteger(result.status) && result.status > 0 ? result.status : 1;
  log(failureHint(code));
  return code;
}

function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const script = electronInstallScript(root);
  process.exitCode = ensureElectron(script, () => spawnSync(process.execPath, [script], { cwd: root, stdio: 'inherit' }));
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) main();
