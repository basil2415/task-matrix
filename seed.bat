@echo off
cd /d "%~dp0"
if exist node.exe (node.exe server\seed.js) else (node server\seed.js)
pause
