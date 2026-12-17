#!/usr/bin/env pwsh
<#
.SYNOPSIS
    Start Microsoft Edge with the Chrome DevTools Protocol (CDP) port enabled.

.DESCRIPTION
    Edge/Chrome refuse to open --remote-debugging-port on the default profile directory.
    Workaround: create an NTFS directory junction pointing at the real "User Data" folder
    and launch with the junction path as --user-data-dir. Login state, cookies and
    extensions are preserved because it is the same underlying directory.
    This script is ASCII-only on purpose so it also runs under Windows PowerShell 5.1.

.PARAMETER LinkDir
    Junction directory. Default: "$env:LOCALAPPDATA\edge-cdp-link".
    Must NOT be the default User Data directory itself.

.PARAMETER Port
    Debug port. Default 9222.

.PARAMETER ProfileDir
    Profile directory name. Default "Default".

.PARAMETER EdgePath
    Path to msedge.exe. Auto-detected when omitted.

.PARAMETER NoKill
    Do not close a running Edge. Note: if an existing non-debug instance already owns the
    profile, the new process will hand off to it and the port will NOT be listening.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\edge-cdp.ps1
    powershell -ExecutionPolicy Bypass -File .\edge-cdp.ps1 -Port 9223 -LinkDir D:\edge_link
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
if (-not $EdgePath -or -not (Test-Path $EdgePath)) { Write-Output "msedge.exe not found; pass -EdgePath"; exit 1 }

$real = Join-Path $env:LOCALAPPDATA "Microsoft\Edge\User Data"
if (-not (Test-Path "$real\Local State")) { Write-Output "Edge User Data not found: $real"; exit 1 }

# 1) Create the directory junction if needed
if (-not (Test-Path "$LinkDir\Local State")) {
  New-Item -ItemType Directory -Force -Path (Split-Path $LinkDir) | Out-Null
  if (Test-Path $LinkDir) { cmd /c rmdir "$LinkDir" | Out-Null }
  cmd /c mklink /J "$LinkDir" "$real" | Out-Null
}
if (-not (Test-Path "$LinkDir\Local State")) { Write-Output "Failed to create junction: $LinkDir"; exit 1 }

# 2) Close running Edge (graceful first, then force)
if (-not $NoKill) {
  Get-Process msedge -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { $_.CloseMainWindow() | Out-Null }
  for ($i = 0; $i -lt 10; $i++) { Start-Sleep -Milliseconds 700; if (-not (Get-Process msedge -ErrorAction SilentlyContinue)) { break } }
  $left = Get-Process msedge -ErrorAction SilentlyContinue
  if ($left) { $left | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep -Seconds 3 }
}

# 3) Launch with the debug port (restores the previous session's tabs)
Start-Process $EdgePath -ArgumentList "--remote-debugging-port=$Port", "--user-data-dir=$LinkDir", "--profile-directory=$ProfileDir", '--restore-last-session', '--no-first-run', '--no-default-browser-check'
Start-Sleep -Seconds 10

# 4) Verify
$node = if ($env:DSH_NODE) { $env:DSH_NODE } else { "node" }
& $node -e "fetch('http://127.0.0.1:$Port/json/version').then(r=>r.json()).then(j=>console.log('CDP OK', j.Browser)).catch(e=>console.log('CDP DOWN', e.message))"
