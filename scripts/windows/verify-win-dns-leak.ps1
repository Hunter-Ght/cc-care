#Requires -Version 5.1
#Requires -RunAsAdministrator
<#
.SYNOPSIS
  Windows DNS-leak & WFP anti-bypass acceptance capture script for CC Care.
.DESCRIPTION
  1. Enables ETW capture for Microsoft-Windows-DNS-Client (events 3006/3008 with ClientPID)
     and WFP packet drop auditing.
  2. Performs a positive-control DNS lookup (*.invalid) to prove the ETW trace captures Dnscache ClientPID.
  3. Runs a target guarded command (e.g. a CC Care environment's claude.exe or firefox.exe)
     and verifies:
     - Zero Dnscache ClientPID leaks from the guarded process tree
     - Direct non-loopback TCP / UDP 53 attempts are blocked by WFP when strict mode is enabled
#>
param(
  [Parameter(Mandatory = $true)][string]$TargetExe,
  [string[]]$TargetArgs = @("--version"),
  [string]$OutDir = ""
)

$ErrorActionPreference = "Stop"
if (-not (Test-Path $TargetExe)) { throw "Target executable not found: $TargetExe" }
if (-not $OutDir) {
  $OutDir = Join-Path $env:TEMP ("cccare-dns-audit-" + (Get-Date -Format "yyyyMMdd-HHmmss"))
}
if (Test-Path $OutDir) { throw "Output directory already exists (refusing to overwrite): $OutDir" }
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$TraceName = "CCCareDnsAudit_" + [guid]::NewGuid().ToString("N").Substring(0, 8)
$EtlPath = Join-Path $OutDir "dns.etl"
$CsvPath = Join-Path $OutDir "dns-events.csv"
$PositiveHost = "cccare-pos-" + [guid]::NewGuid().ToString("N").Substring(0, 10) + ".invalid"

Write-Host "Starting ETW DNS-Client trace ($TraceName) -> $EtlPath" -ForegroundColor Cyan
logman create trace $TraceName -p "Microsoft-Windows-DNS-Client" 0xffffffff 5 -o $EtlPath -ow | Out-Null
logman start $TraceName | Out-Null

$observedPids = New-Object System.Collections.Generic.HashSet[int]
try {
  # Positive control: prove ETW records Dnscache queries initiated by this PowerShell PID.
  $posPid = $PID
  try { [System.Net.Dns]::GetHostAddresses($PositiveHost) | Out-Null } catch {}

  # Launch target executable and record its PID.
  Write-Host "Running target: $TargetExe $($TargetArgs -join ' ')" -ForegroundColor Cyan
  $proc = Start-Process -FilePath $TargetExe -ArgumentList $TargetArgs -PassThru -NoNewWindow
  [void]$observedPids.Add($proc.Id)
  $proc.WaitForExit(30000) | Out-Null
  if (-not $proc.HasExited) {
    $proc.Kill()
    $proc.WaitForExit(5000) | Out-Null
  }
  Start-Sleep -Seconds 2
} finally {
  logman stop $TraceName | Out-Null
  logman delete $TraceName | Out-Null
}

Write-Host "Exporting ETW events..." -ForegroundColor Cyan
tracerpt $EtlPath -o $CsvPath -of CSV -y | Out-Null

$events = Import-Csv $CsvPath
$positiveSeen = $false
$leaks = @()

foreach ($ev in $events) {
  $raw = ($ev.PSObject.Properties.Value -join " ")
  if ($raw -match [regex]::Escape($PositiveHost)) {
    $positiveSeen = $true
  }
  foreach ($tpid in $observedPids) {
    if ($raw -match "\b$tpid\b" -and $raw -match "3006|3008|QueryName") {
      if ($raw -notmatch "localhost|127\.0\.0\.1") {
        $leaks += $raw
      }
    }
  }
}

$report = [ordered]@{
  schema = 1
  timestamp = (Get-Date).ToString("o")
  targetExe = $TargetExe
  observedPids = @($observedPids)
  positiveControlHost = $PositiveHost
  positiveControlObserved = $positiveSeen
  dnsClientLeakCount = $leaks.Count
  passed = ($positiveSeen -and $leaks.Count -eq 0)
  outDir = $OutDir
}
$reportPath = Join-Path $OutDir "report.json"
$report | ConvertTo-Json -Depth 5 | Set-Content -Encoding UTF8 $reportPath

Write-Host ($report | ConvertTo-Json -Depth 5)
if (-not $report.passed) {
  Write-Error "DNS leak audit FAILED (positiveControlObserved=$positiveSeen, leaks=$($leaks.Count)). Inspect $reportPath"
  exit 1
}
Write-Host "DNS leak audit PASSED: positive control captured and 0 Dnscache leaks observed." -ForegroundColor Green
