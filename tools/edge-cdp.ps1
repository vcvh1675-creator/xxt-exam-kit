#!/usr/bin/env pwsh
<#
.SYNOPSIS
    把 Microsoft Edge 以「可 CDP 调试」方式启动。

.DESCRIPTION
    Edge/Chrome 禁止在默认配置目录开启 --remote-debugging-port。
    做法：给真实 User Data 目录建一个 NTFS 目录联接（junction），
    再用联接路径作为 --user-data-dir 启动 —— 登录态、Cookie、扩展全部保留。

.PARAMETER LinkDir
    联接目录，默认 "$env:LOCALAPPDATA\edge-cdp-link"。不要指向默认的 User Data 本身。

.PARAMETER Port
    调试端口，默认 9222。

.PARAMETER ProfileDir
    Profile 名，默认 Default。

.PARAMETER EdgePath
    msedge.exe 路径，默认自动探测。

.PARAMETER NoKill
    不关闭已运行的 Edge（此时若已有实例占用同一 profile，会复用旧实例导致端口不监听）。

.EXAMPLE
    pwsh -File edge-cdp.ps1
    pwsh -File edge-cdp.ps1 -Port 9222 -LinkDir D:\edge_link
#>
param(
  [string]$LinkDir = "$env:LOCALAPPDATA\edge-cdp-link",
  [int]$Port = 9222,
  [string]$ProfileDir = "Default",
  [string]$EdgePath = "",
  [switch]$NoKill
)

$ErrorActionPreference = "Stop"

if (-not $EdgePath) {
  $cands = @(
    "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
  )
  $EdgePath = $cands | Where-Object { Test-Path $_ } | Select-Object -First 1
}
if (-not $EdgePath -or -not (Test-Path $EdgePath)) { Write-Output "找不到 msedge.exe，请用 -EdgePath 指定"; exit 1 }

$real = Join-Path $env:LOCALAPPDATA "Microsoft\Edge\User Data"
if (-not (Test-Path "$real\Local State")) { Write-Output "找不到 Edge 用户数据：$real"; exit 1 }

# 1) 目录联接（不存在才建）
if (-not (Test-Path "$LinkDir\Local State")) {
  New-Item -ItemType Directory -Force -Path (Split-Path $LinkDir) | Out-Null
  if (Test-Path $LinkDir) { cmd /c rmdir "$LinkDir" | Out-Null }
  cmd /c mklink /J "$LinkDir" "$real" | Out-Null
}
if (-not (Test-Path "$LinkDir\Local State")) { Write-Output "联接创建失败：$LinkDir"; exit 1 }

# 2) 关闭现有 Edge（先优雅，再强杀）
if (-not $NoKill) {
  Get-Process msedge -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { $_.CloseMainWindow() | Out-Null }
  for ($i = 0; $i -lt 10; $i++) { Start-Sleep -Milliseconds 700; if (-not (Get-Process msedge -ErrorAction SilentlyContinue)) { break } }
  $left = Get-Process msedge -ErrorAction SilentlyContinue
  if ($left) { $left | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep -Seconds 3 }
}

# 3) 带调试端口启动
Start-Process $EdgePath -ArgumentList "--remote-debugging-port=$Port", "--user-data-dir=$LinkDir", "--profile-directory=$ProfileDir", '--restore-last-session', '--no-first-run', '--no-default-browser-check'
Start-Sleep -Seconds 10

# 4) 校验
$node = if ($env:DSH_NODE) { $env:DSH_NODE } else { "node" }
& $node -e "fetch('http://127.0.0.1:$Port/json/version').then(r=>r.json()).then(j=>console.log('CDP OK', j.Browser)).catch(e=>console.log('CDP DOWN', e.message))"
