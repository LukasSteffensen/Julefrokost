@echo off
rem Downloads the music for the shared screen into public\music (only what is missing).
cd /d "%~dp0"
node hent-musik.js
pause
