# 生成「Agent 仪表台」快捷方式（Windows .lnk）。
# 默认放到桌面；-StartMenu 改为放到开始菜单「所有应用」。
# 默认每次都重新构建，避免源码已改仍指向旧产物；-NoBuild 跳过构建、直接使用现有产物。
#
#   powershell -ExecutionPolicy Bypass -File scripts/make-shortcut.ps1
#   powershell -ExecutionPolicy Bypass -File scripts/make-shortcut.ps1 -StartMenu
#   powershell -ExecutionPolicy Bypass -File scripts/make-shortcut.ps1 -Name "Agent 仪表台"
#   powershell -ExecutionPolicy Bypass -File scripts/make-shortcut.ps1 -NoBuild
param(
  [string]$Name = 'Agent 仪表台',
  [switch]$StartMenu,
  [switch]$NoBuild
)

$ErrorActionPreference = 'Stop'

$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$electron = Join-Path $root 'node_modules\electron\dist\electron.exe'
# 快捷方式用浅底板图标（浅色桌面上更清晰）；深底版保留在 assets\icon.ico
$icon = Join-Path $root 'assets\icon-light.ico'
$main = Join-Path $root 'dist\shell\main.js'

if (-not (Test-Path $electron)) {
  Write-Host '未检测到 Electron 二进制，正在运行 install-electron...'
  Push-Location $root
  try {
    & npm.cmd run install:electron
    if ($LASTEXITCODE -ne 0) { throw 'install-electron 失败' }
  } finally {
    Pop-Location
  }
}
if (-not (Test-Path $electron)) {
  throw "找不到 Electron：$electron`n请先在项目目录执行 npm install && npm run install:electron"
}
if (-not (Test-Path $icon)) {
  throw "找不到图标：$icon"
}
if (-not $NoBuild) {
  Write-Host '正在构建（npm run build 与 npm run build:app；跳过请加 -NoBuild）...'
  Push-Location $root
  try {
    & npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw 'npm run build 失败' }
    & npm.cmd run build:app
    if ($LASTEXITCODE -ne 0) { throw 'npm run build:app 失败' }
  } finally {
    Pop-Location
  }
}
if (-not (Test-Path $main)) {
  throw "找不到主进程入口：$main`n请先执行 npm run build && npm run build:app"
}

if ($StartMenu) {
  $dir = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
} else {
  $dir = [Environment]::GetFolderPath('Desktop')
}
$linkPath = Join-Path $dir "$Name.lnk"

$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($linkPath)
$shortcut.TargetPath = $electron
$shortcut.Arguments = "`"$main`""
$shortcut.WorkingDirectory = $root
$shortcut.IconLocation = "$icon,0"
$shortcut.Description = 'AgentDashboard — 本机 AI Agent 额度与用量仪表台'
$shortcut.WindowStyle = 1
$shortcut.Save()

Write-Host "快捷方式已创建：$linkPath"
Write-Host "  目标：$electron `"$main`""
