@echo off
cd /d "%~dp0"
if exist node.exe (
  node.exe update.js
  node.exe server\index.js
) else (
  where node >nul 2>nul || (echo Node.js 24 or newer is required: https://nodejs.org & pause & exit /b 1)
  node update.js
  node server\index.js
)
pause
