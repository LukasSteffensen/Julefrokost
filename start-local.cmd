@echo off
rem Double-click on a laptop at the party (same Wi-Fi as the guests). See start-party.ps1.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-party.ps1" -Local
pause
