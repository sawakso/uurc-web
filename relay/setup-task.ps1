#requires -RunAsAdministrator
# Register the UU signal relay as a boot-time task running as SYSTEM.
#
# Why SYSTEM + AtStartup instead of the logged-on user + AtLogOn:
# the relay must be alive when nobody is logged in (the box reboots while the
# user is away). A per-user AtLogOn task would leave the tunnel down and the
# gateway would silently fall back to a direct (overseas) connection, which UU
# rejects with code=900006.
#
# Run: right-click -> Run with PowerShell (as administrator), or
#      powershell -ExecutionPolicy Bypass -File setup-task.ps1
#
# -SkipStart registers the task without launching it (use when an older relay
# is still serving a live session and you do not want to interrupt it).

param([switch]$SkipStart, [switch]$AutoLogon)

$ErrorActionPreference = "Stop"
$taskName = "UURC-SignalRelay"
$relayDir = "E:\github\uurc-web\relay"
$logPath = Join-Path $relayDir "setup-task.log"

function Write-Step([string]$Message) {
  $line = "$(Get-Date -Format o) $Message"
  Add-Content -Path $logPath -Value $line -Encoding utf8
  Write-Host $line
}

# Log straight into the desktop at boot, with nobody touching the machine.
#
# Two things normally block this and both are handled here:
#   1. Windows 11 "passwordless" mode (DevicePasswordLessBuildVersion=2) ignores
#      AutoAdminLogon entirely -> set to 0.
#   2. AutoAdminLogon needs DefaultUserName/DefaultDomainName; this account has
#      no password, so DefaultPassword stays empty.
function Enable-AutoLogon {
  $winlogon = "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon"
  $cs = Get-CimInstance Win32_ComputerSystem
  $currentUser = $cs.UserName
  if (-not $currentUser) { throw "cannot determine the interactive user; log on once and re-run" }
  $shortName = $currentUser.Split('\')[-1]

  $pl = "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\PasswordLess\Device"
  if (Test-Path $pl) {
    $before = (Get-ItemProperty -Path $pl -Name DevicePasswordLessBuildVersion -ErrorAction SilentlyContinue).DevicePasswordLessBuildVersion
    New-ItemProperty -Path $pl -Name DevicePasswordLessBuildVersion -Value 0 -PropertyType DWord -Force | Out-Null
    Write-Step "passwordless DevicePasswordLessBuildVersion: $before -> 0"
  }

  New-ItemProperty -Path $winlogon -Name AutoAdminLogon -Value "1" -PropertyType String -Force | Out-Null
  New-ItemProperty -Path $winlogon -Name DefaultUserName -Value $shortName -PropertyType String -Force | Out-Null
  New-ItemProperty -Path $winlogon -Name DefaultDomainName -Value $cs.Name -PropertyType String -Force | Out-Null
  New-ItemProperty -Path $winlogon -Name DefaultPassword -Value "" -PropertyType String -Force | Out-Null
  Write-Step "autologon enabled for $currentUser (empty password)"
}

try {
  Write-Step "start"

  $existing = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  if ($existing) {
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
    Write-Step "removed previous task"
  }

  # Run node.exe directly. Going through `cmd.exe /c start-relay.cmd` looked tidy
  # but broke for real: cmd misparses LF-only batch files and ate the first
  # character after the redirect, so node never actually started.
  $nodeExe = "D:\Adobe\node\node.exe"
  if (-not (Test-Path $nodeExe)) {
    $found = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
    if (-not $found) { throw "node.exe not found; install Node or edit `$nodeExe" }
    $nodeExe = $found
  }
  Write-Step "node: $nodeExe"

  $action = New-ScheduledTaskAction `
    -Execute $nodeExe `
    -Argument "relay.mjs" `
    -WorkingDirectory $relayDir

  $trigger = New-ScheduledTaskTrigger -AtStartup

  $settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -RestartCount 999 `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -ExecutionTimeLimit (New-TimeSpan -Days 0) `
    -MultipleInstances IgnoreNew

  $principal = New-ScheduledTaskPrincipal -UserId "SYSTEM" -LogonType ServiceAccount -RunLevel Highest

  Register-ScheduledTask `
    -TaskName $taskName `
    -Action $action `
    -Trigger $trigger `
    -Settings $settings `
    -Principal $principal `
    -Description "UU remote-control signal relay: dial out from a mainland IP so UU does not reject the gateway with international_connect_denied" `
    -Force | Out-Null

  Write-Step "registered as AtStartup/SYSTEM"

  if ($AutoLogon) {
    Enable-AutoLogon
  }

  if ($SkipStart) {
    Write-Step "skipped start (-SkipStart)"
    exit 0
  }

  # Kill any relay already running: two relays fighting over one tunnel makes the
  # gateway keep detaching and re-attaching, which breaks live sessions.
  $stale = Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
    Where-Object { $_.CommandLine -match 'relay\.mjs' }
  foreach ($proc in $stale) {
    try {
      Stop-Process -Id $proc.ProcessId -Force -ErrorAction Stop
      Write-Step ("stopped stale relay pid=" + $proc.ProcessId)
    } catch {
      Write-Step ("could not stop pid=" + $proc.ProcessId + ": " + $_.Exception.Message)
    }
  }
  Start-Sleep -Seconds 1

  Start-ScheduledTask -TaskName $taskName
  Start-Sleep -Seconds 6
  $state = (Get-ScheduledTask -TaskName $taskName).State
  Write-Step "started, state=$state"
  exit 0
} catch {
  Write-Step ("ERROR " + $_.Exception.Message)
  exit 1
}
