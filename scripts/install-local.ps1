# 把刚打包好的安装包静默装到本机：覆盖已安装的 Magpie（装在哪就装回哪），装完重新打开
# 用法：powershell -File scripts/install-local.ps1 -Setup dist\Magpie-Setup-1.3.0.exe -Version 1.3.0
# 本机没装过就跳过；按"所有用户"装的会弹一次管理员确认
param([Parameter(Mandatory)][string]$Setup, [Parameter(Mandatory)][string]$Version)
$ErrorActionPreference = 'Stop'

$keys = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
        'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
        'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall'
$find = { Get-ChildItem $keys -ErrorAction SilentlyContinue | ForEach-Object { Get-ItemProperty $_.PSPath } |
          Where-Object { $_.DisplayName -like 'Magpie*' -and $_.UninstallString } | Select-Object -First 1 }

$app = & $find
if (-not $app) { Write-Host '本机没有安装 Magpie，跳过本地更新。'; exit 0 }
if ($app.UninstallString -notmatch '^"?(.+?)\\Uninstall Magpie\.exe"?') { throw "看不懂卸载路径：$($app.UninstallString)" }
$dir = $Matches[1]
$allUsers = $app.UninstallString -match '/allusers'
Write-Host "本地 $($app.DisplayVersion) → $Version（$dir）"

# 先关掉正在运行的 Magpie（连同读 iPhone / iPad 的 MagpieUsb），否则文件被占用装不上
$mine = { Get-Process -Name 'Magpie', 'MagpieUsb' -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$dir\*" } }
$running = & $mine
if ($running) {
  $running | ForEach-Object { $null = $_.CloseMainWindow() }
  Start-Sleep -Seconds 3
  & $mine | Stop-Process -Force
  Start-Sleep -Seconds 1
}

# /D= 必须放最后、路径不加引号（NSIS 的规矩）
$argv = @('/S')
if ($allUsers) { $argv += '/allusers' }
$argv += "/D=$dir"
$p = if ($allUsers) { Start-Process (Resolve-Path $Setup) -ArgumentList $argv -Verb RunAs -Wait -PassThru }
     else { Start-Process (Resolve-Path $Setup) -ArgumentList $argv -Wait -PassThru }
if ($p.ExitCode -ne 0) { throw "安装程序退出码 $($p.ExitCode)" }

$now = (& $find).DisplayVersion
if ($now -ne $Version) { throw "装完后本地版本是 $now，不是 $Version" }
Start-Process (Join-Path $dir 'Magpie.exe')
Write-Host "本地已更新到 $Version 并重新打开。"
