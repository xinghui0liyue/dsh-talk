<#
  restart-wmi.ps1 (dsh-talk helper)

  Launches restart-dsh.ps1 through WMI Win32_Process.Create so the restart script
  is created by WmiPrvSE and runs outside the DSH process tree / job.
  A PowerShell spawned from inside DSH (detached or via cmd /c start) dies
  together with DSH when DSH is force-killed (observed 2026-12-20 16:09),
  which leaves DSH down.

  Accepts the same parameters as restart-dsh.ps1 and forwards them.
#>
param(
  [switch]$Force,
  [int]$Delay = 0,
  [int]$WaitSeconds = 20,
  [string]$Exe = '',
  [string]$DshLog = '',
  [string]$LogFile = '',
  [string]$Config = ''
)

$ErrorActionPreference = 'Stop'

function Quote([string]$s) {
  return '"' + ($s -replace '"', '\"') + '"'
}

$psExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$script = Join-Path $PSScriptRoot 'restart-dsh.ps1'

$parts = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Quote $script), '-Delay', "$Delay", '-WaitSeconds', "$WaitSeconds")
if ($Exe) { $parts += @('-Exe', (Quote $Exe)) }
if ($DshLog) { $parts += @('-DshLog', (Quote $DshLog)) }
if ($LogFile) { $parts += @('-LogFile', (Quote $LogFile)) }
if ($Config) { $parts += @('-Config', (Quote $Config)) }
if ($Force) { $parts += '-Force' }

$cmdLine = (Quote $psExe) + ' ' + ($parts -join ' ')
try {
  $r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $cmdLine }
} catch {
  Write-Host "restart-wmi: Win32_Process.Create error: $($_.Exception.Message)"
  exit 1
}
if ($r.ReturnValue -ne 0) {
  Write-Host "restart-wmi: Win32_Process.Create failed, ReturnValue=$($r.ReturnValue)"
  exit 1
}
exit 0
