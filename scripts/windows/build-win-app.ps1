#Requires -Version 5.1
<#
.SYNOPSIS
  Build the CC Care Windows installer.
.DESCRIPTION
  1. scripts/windows/stage-win-core.cjs stages the shared, code-protected core,
     builds cccare-win-helper.exe, cccare-shim.exe, cccare-convert.exe and
     mihomo.exe from the vendored, hash-checked Mihomo source with the pinned
     Go (no downloaded proxy binary), and copies the GPL licenses and source.
  2. Copies the official Node.js 22 win-x64 executable.
  3. Builds the Tauri 2 + WebView2 NSIS installer into dist/.
  While runtime/platform/support.cjs has any core Windows feature that is not
  accepted on a real machine, the installer is marked as PREVIEW.
.EXAMPLE
  $env:CAC_GO = "C:\go1.26.8\bin\go.exe"
  .\scripts\windows\build-win-app.ps1 -NodeExe "C:\Program Files\nodejs\node.exe"
#>
param(
  [string]$NodeExe = "",
  [switch]$SkipTauri
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$WinApp = Join-Path $RepoRoot "windows-app"
$ResRoot = Join-Path $WinApp "src-tauri\resources"
$DistDir = Join-Path $RepoRoot "dist"
$Utf8 = New-Object System.Text.UTF8Encoding($false)

if (-not $NodeExe) {
  $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
  if (-not $cmd) { throw "Missing node.exe (Node 22 x64). Pass -NodeExe explicitly." }
  $NodeExe = $cmd.Source
}
if (-not (Test-Path $NodeExe)) { throw "Node binary not found: $NodeExe" }

Write-Host "=== 1. Staging core, helpers and Mihomo ===" -ForegroundColor Cyan
if (Test-Path $ResRoot) { Remove-Item -Recurse -Force $ResRoot }
New-Item -ItemType Directory -Force -Path $DistDir | Out-Null
$env:NODE_OPTIONS = ""
$env:BUN_OPTIONS = ""
& $NodeExe (Join-Path $RepoRoot "scripts\windows\stage-win-core.cjs") $ResRoot
if ($LASTEXITCODE -ne 0) { throw "stage-win-core.cjs failed" }
$build = Get-Content -Raw -Encoding UTF8 (Join-Path $ResRoot "windows-build.json") | ConvertFrom-Json
$Version = (Get-Content -Raw -Encoding UTF8 (Join-Path $WinApp "src-tauri\tauri.conf.json") | ConvertFrom-Json).version

Write-Host "=== 2. Bundling official Node.js win-x64 ===" -ForegroundColor Cyan
Copy-Item -Force $NodeExe (Join-Path $ResRoot "node.exe")

if ($SkipTauri) {
  Write-Host "Staged resources at $ResRoot (channel: $($build.channel))." -ForegroundColor Green
  exit 0
}

Write-Host "=== 3. Building Tauri 2 Windows NSIS installer ===" -ForegroundColor Cyan
Push-Location $WinApp
npm ci --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { Pop-Location; throw "windows-app npm ci failed" }
npm run tauri build -- --bundles nsis
if ($LASTEXITCODE -ne 0) { Pop-Location; throw "tauri build failed" }
Pop-Location

$nsisDir = Join-Path $WinApp "src-tauri\target\release\bundle\nsis"
$installer = Get-ChildItem -Path $nsisDir -Filter "*-setup.exe" | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $installer) { throw "NSIS installer not found in $nsisDir" }

$Suffix = if ($build.channel -eq "release") { "" } else { "-preview" }
$OutName = "CC-Care-$Version$Suffix-windows-x64-setup.exe"
$OutPath = Join-Path $DistDir $OutName
Copy-Item -Force $installer.FullName $OutPath
$OutHash = (Get-FileHash -Algorithm SHA256 $OutPath).Hash.ToLower()
[System.IO.File]::WriteAllText("$OutPath.sha256", "$OutHash  $OutName`n", $Utf8)

Write-Host "=== Build Complete ($($build.channel)) ===" -ForegroundColor Green
Write-Host "Installer : $OutPath"
Write-Host "SHA-256   : $OutHash"
if ($build.channel -ne "release") {
  Write-Host "PREVIEW: not accepted on a real Windows machine yet ($($build.support.notReady -join ', ')). Do not sell or publish." -ForegroundColor Yellow
}
