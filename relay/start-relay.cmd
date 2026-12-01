@echo off
rem 由计划任务调用：把信令中继跑成常驻进程，输出追加到 relay.log。
rem 日志是 UTF-8，用 PowerShell 看：Get-Content relay\relay.log -Tail 50 -Encoding utf8
rem
rem 这里自己带一层「退出就重来」的循环：node 可能是正常退出（exit 0），
rem 计划任务的失败重启不会理会，靠这层兜住。
chcp 65001 >nul
cd /d "%~dp0"
:loop
"D:\Adobe\node\node.exe" relay.mjs >> relay.log 2>&1
rem 日志太大就轮转一下，别让它无限长。
for %%A in (relay.log) do if %%~zA GTR 5242880 move /y relay.log relay.log.1 >nul 2>&1
timeout /t 10 /nobreak >nul
goto loop
