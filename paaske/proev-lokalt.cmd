@echo off
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js mangler. Hent det paa https://nodejs.org & pause & exit /b 1)
if not exist node_modules call npm install --no-fund --no-audit
call npm run lokalt
pause
