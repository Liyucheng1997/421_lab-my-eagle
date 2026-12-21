# Compile the iPhone / iPad cable helper with the .NET Framework compiler built into Windows.
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$out = Join-Path $root 'usb\bin'
New-Item -ItemType Directory -Force $out | Out-Null
& $csc /nologo /optimize+ /platform:x64 /target:exe /codepage:65001 /out:"$out\MagpieUsb.exe" /r:System.Web.Extensions.dll (Join-Path $root 'usb\MagpieUsb.cs')
if ($LASTEXITCODE) { throw "MagpieUsb build failed" }
