import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { isLaunchMode, LAUNCH_TOOLS, type LaunchResult, type LaunchTool } from './agent-launch-contract.js';
import { scrubDashboardEnv } from './config.js';

const execute = promisify(execFile);
const CLI: Partial<Record<LaunchTool, string>> = {
  'claude-code': 'claude', 'deepseek-harness': 'dsh', hermes: 'hermes', zcode: 'zcode', codex: 'codex', antigravity: 'agy',
};
const DESKTOP_APP_IDS: Partial<Record<LaunchTool, string>> = {
  'deepseek-harness': 'com.deepseek.dsh',
  zcode: 'dev.zcode.app',
  codex: 'OpenAI.Codex_2p2nqsd0c76g0!App',
  workbuddy: 'WorkBuddy.WorkBuddy',
  antigravity: 'electron.app.Antigravity',
};

const vscode = String.raw`
try {
  $handler = Get-Item -LiteralPath 'Registry::HKEY_CLASSES_ROOT\vscode\shell\open\command' -ErrorAction SilentlyContinue
  if ($handler -and $handler.GetValue('') -match '^"([^"]+)"') {
    $code = Join-Path (Split-Path -Parent $Matches[1]) 'bin\code.cmd'
    if ((Test-Path -LiteralPath $code -PathType Leaf) -and ((& $code --list-extensions 2>$null) -contains 'anthropic.claude-code')) {
      Start-Process 'vscode://anthropic.claude-code/open'
      Write-Output 'vscode'
      exit 0
    }
  }
} catch { }
`;

function desktop(tool: LaunchTool, appId: string): string {
  return String.raw`
$appId = '${appId}'
$installed = (Get-StartApps -ErrorAction SilentlyContinue | Where-Object AppID -eq $appId | Select-Object -First 1)
${tool === 'codex' ? "$installed = $installed -or (Get-AppxPackage -Name OpenAI.Codex -ErrorAction SilentlyContinue | Where-Object PackageFamilyName -eq 'OpenAI.Codex_2p2nqsd0c76g0' | Select-Object -First 1)" : ''}
if ($installed) {
  try {
    Start-Process (Join-Path $env:WINDIR 'explorer.exe') -ArgumentList ('shell:AppsFolder\' + $appId)
    Write-Output 'desktop'
    exit 0
  } catch { }
}
`;
}

function terminal(tool: LaunchTool, cli: string): string {
  const args = tool === 'hermes' ? " 'chat'" : '';
  // The launcher resolves the executable before opening a terminal. The inner command receives
  // the absolute path as a single-quoted literal, so spaces and PowerShell metacharacters stay data.
  return String.raw`
$command = Get-Command -Name '${cli}.exe','${cli}.cmd' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $command) { Write-Output 'unavailable'; exit 0 }
$quoted = "'" + $command.Source.Replace("'", "''") + "'"
$commandText = 'Set-Location -LiteralPath ([Environment]::GetFolderPath("UserProfile")); & ' + $quoted + "${args}"
$encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($commandText))
$psArgs = @('-NoLogo', '-NoProfile', '-NoExit', '-EncodedCommand', $encoded)
$wt = Get-Command wt.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if ($wt) {
  try {
    $process = Start-Process $wt.Source -ArgumentList (@('-w', 'new', 'new-tab', 'powershell.exe') + $psArgs) -PassThru
    if (-not $process.WaitForExit(400) -or $process.ExitCode -eq 0) { Write-Output 'terminal'; exit 0 }
  } catch { }
}
Start-Process (Join-Path $PSHOME 'powershell.exe') -WorkingDirectory ([Environment]::GetFolderPath('UserProfile')) -ArgumentList $psArgs
Write-Output 'terminal'
`;
}

export interface LaunchLocalOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  run?: (file: string, args: readonly string[], options: { cwd: string; env: NodeJS.ProcessEnv; timeout: number; windowsHide: boolean }) => Promise<{ stdout: string }>;
}

export async function launchLocalAgent(tool: LaunchTool, options: LaunchLocalOptions = {}): Promise<LaunchResult> {
  if ((options.platform ?? process.platform) !== 'win32') return { error: '当前系统暂不支持从仪表盘启动本机工具' };
  const appId = DESKTOP_APP_IDS[tool];
  const cli = CLI[tool];
  const preferred = tool === 'claude-code' ? vscode : appId ? desktop(tool, appId) : '';
  const fallback = cli ? terminal(tool, cli) : "Write-Output 'unavailable'";
  const script = `$ErrorActionPreference = 'Stop'\n${preferred}\n${fallback}`;
  const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const env = scrubDashboardEnv(options.env ?? process.env);
  const run = options.run ?? execute;
  try {
    const { stdout } = await run(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64')], { cwd: homedir(), env, timeout: 12_000, windowsHide: true });
    const mode = stdout.trim().split(/\r?\n/).at(-1);
    if (isLaunchMode(mode)) return { mode };
    if (mode === 'unavailable') return { error: cli
      ? `未找到 ${LAUNCH_TOOLS[tool]} 的可用启动入口，请检查安装状态和 PATH`
      : `未找到 ${LAUNCH_TOOLS[tool]} 的可用桌面入口，请检查安装状态` };
  } catch {
    // Keep child diagnostics out of the response because they can include local paths.
  }
  return { error: `无法打开 ${LAUNCH_TOOLS[tool]}，请检查${cli ? '本机应用或终端' : '桌面应用'}` };
}
