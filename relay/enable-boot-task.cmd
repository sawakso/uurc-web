@echo off
rem One-time setup: make the signal relay start at boot, before anyone logs in.
rem Double-click this file. It asks Windows for administrator rights on its own
rem (UAC is configured to approve without a prompt on this machine).
rem
rem After it finishes the machine can be rebooted with nobody logged in and the
rem relay will still come up, so remote control keeps working from outside.
setlocal
fltmc >nul 2>&1
if errorlevel 1 (
  echo Requesting administrator rights...
  powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)

echo Registering boot task UURC-SignalRelay ...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-task.ps1" -AutoLogon
echo.
echo ---- result ----
powershell -NoProfile -Command "Get-ScheduledTask -TaskName 'UURC-SignalRelay' | Select-Object TaskName,State | Format-List; (Get-ScheduledTask -TaskName 'UURC-SignalRelay').Principal | Select-Object UserId,LogonType | Format-List; Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon' | Select-Object AutoAdminLogon,DefaultUserName,DefaultDomainName | Format-List; Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\PasswordLess\Device' -ErrorAction SilentlyContinue | Select-Object DevicePasswordLessBuildVersion | Format-List; Get-Content '%~dp0setup-task.log' -Tail 6 -Encoding utf8"
echo.
echo Done. The relay now starts at boot, and Windows logs into the desktop by itself.
pause
