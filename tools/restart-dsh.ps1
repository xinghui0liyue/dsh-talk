<#
  DSH NEXT restart script (generic version).

  Restarts the DSH NEXT desktop main process:
    1. finds the main process (excludes --type= children and the host)
    2. graceful close via CloseMainWindow; if it does not exit within
       WaitSeconds it aborts and tells you to restart from the app
       (unless -Force is given)
    3. -Force: Stop-Process -Force (unclean; a recovery panel may appear)
    4. relaunches the exe and verifies the new run: Host ready and
       safeMode (from the desktop next log)

  Other companion processes that must be started together with DSH are
  not handled here by default. Extend this script, or copy the daemon
  spawn pattern from lib\index.js (spawn with --parent, kill on exit).

  Usage:
    powershell -NoProfile -ExecutionPolicy Bypass -File tools\restart-dsh.ps1 -Exe "<path to DSH NEXT.exe>" -DshLog "<path to desktop-next.log>" -Delay 60
    powershell -NoProfile -ExecutionPolicy Bypass -File tools\restart-dsh.ps1 -Exe "<path to DSH NEXT.exe>" -Force -Delay 60

  -Exe defaults to the DSH_NEXT_EXE environment variable.
  -DshLog defaults to %DSH_HOME%\logs\desktop-next.log when DSH_HOME is set;
  if it cannot be found, the post-restart verification is skipped.
#>
param(
  [switch]$Force,
  [int]$Delay = 0,
  [int]$WaitSeconds = 20,
  [string]$Exe = '',
  [string]$DshLog = '',
  [string]$LogFile = ''
)

$ErrorActionPreference = 'Continue'

if (-not $Exe) { $Exe = $env:DSH_NEXT_EXE }
if (-not $Exe) {
  Write-Host 'ERROR: -Exe not given and DSH_NEXT_EXE is not set.'
  Write-Host 'Example: -Exe "C:\Program Files\DSH NEXT\DSH NEXT.exe"'
  exit 1
}
if (-not $DshLog -and $env:DSH_HOME) { $DshLog = Join-Path $env:DSH_HOME 'logs\desktop-next.log' }
if (-not $LogFile) { $LogFile = Join-Path $PSScriptRoot 'restart-dsh.log' }

$procName = [System.IO.Path]::GetFileNameWithoutExtension($Exe)
$utf8 = New-Object System.Text.UTF8Encoding($false)

function Log([string]$m) {
  $line = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $m"
  try { [System.IO.File]::AppendAllText($LogFile, $line + [Environment]::NewLine, $utf8) } catch { }
  Write-Host $line
}

# Match only the desktop main process: "...<procName>.exe" (normal)
# or "...<procName>.exe" --next-* (stage flags / safe mode).
function Get-DshMain {
  Get-CimInstance Win32_Process -Filter "Name='$procName.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match ('^\s*"[^"]*' + [regex]::Escape($procName) + '\.exe"\s*(--next-[a-z-]+\s*)*$') } |
    Select-Object -First 1
}

function Wait-DshGone([int]$seconds) {
  $i = 0
  while ($i -lt $seconds) {
    if (-not (Get-DshMain)) { return $true }
    Start-Sleep -Seconds 1
    $i++
  }
  return $false
}

if ($Delay -gt 0) {
  Log "armed: will restart in $Delay s (force=$Force)"
  Start-Sleep -Seconds $Delay
}

$main = Get-DshMain
if (-not $main) {
  Log 'no DSH main process found: starting it'
  Start-Process $Exe
  Log "started: $Exe"
  exit 0
}

$inSafe = $main.CommandLine -match '--next-safe-mode'
Log "main pid=$($main.ProcessId) safeMode=$inSafe"
if ($inSafe) {
  Log 'NOTE: currently in SAFE MODE; restarting without flags returns to the normal profile'
}

if (-not $Force) {
  $proc = Get-Process -Id $main.ProcessId -ErrorAction SilentlyContinue
  $sent = $false
  if ($proc) { $sent = $proc.CloseMainWindow() }
  Log "graceful attempt: CloseMainWindow -> $sent"
  if (Wait-DshGone $WaitSeconds) {
    Log 'DSH exited gracefully after CloseMainWindow'
  } else {
    Log 'ABORT: DSH did not exit. Reason: closeToTray defaults to true, so WM_CLOSE only hides the window.'
    Log 'ABORT: restart it from the app instead - tray/menu "Restart DSH NEXT" or "Quit", then launch the exe.'
    Log 'ABORT: nothing was killed. Use -Force only if you accept the recovery panel / safe-mode risk.'
    Write-Host 'Nothing was killed. Restart DSH from the app menu, or pass -Force to kill it.'
    exit 1
  }
} else {
  Log 'FORCE kill requested: Stop-Process -Force (UNCLEAN; a recovery panel may appear - do NOT pick Enter Safe Mode)'
  Get-Process -Name $procName -ErrorAction SilentlyContinue |
    ForEach-Object { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue }
  if (-not (Wait-DshGone 20)) {
    Log 'ERROR: some DSH processes still alive after force kill'
    exit 1
  }
  Log 'force kill done'
}

Start-Sleep -Seconds 2
Start-Process $Exe -RedirectStandardOutput (Join-Path $PSScriptRoot 'launcher-out.log') -RedirectStandardError (Join-Path $PSScriptRoot 'launcher-err.log')
Log "relaunched: $Exe"

if (-not $DshLog -or -not (Test-Path $DshLog)) {
  Log 'verify skipped: desktop log not found (pass -DshLog or set DSH_HOME)'
  Log 'OK: DSH relaunched'
  exit 0
}

# Verify: wait for Host ready, then check safeMode of this run's run.start line.
$deadline = (Get-Date).AddSeconds(75)
$ready = $false
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Seconds 2
  $tail = Get-Content $DshLog -Tail 120 -ErrorAction SilentlyContinue
  if ($tail | Select-String -Quiet 'Host ready: desktop') { $ready = $true; break }
}

$tail2 = Get-Content $DshLog -Tail 200 -ErrorAction SilentlyContinue
$startLine = $tail2 | Select-String 'run\.start' | Select-Object -Last 1
$safeNow = 'unknown'
if ($startLine) {
  if ($startLine.Line -match '"safeMode":(true|false)') { $safeNow = $matches[1] }
}

Log "verify: hostReady=$ready safeMode=$safeNow"

if (-not $ready) {
  Log 'WARN: Host ready not seen in 75 s - check the log and the failure report under dsh-home\logs'
  exit 2
}
if ($safeNow -eq 'true') {
  Log 'WARN: this run started in SAFE MODE (check for --next-safe-mode on the command line)'
  exit 3
}
Log 'OK: DSH back in normal mode'
exit 0
