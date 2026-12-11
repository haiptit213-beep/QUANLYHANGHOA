@echo off
REM Chay thu app tren may: http://localhost:8787
cd /d "%~dp0"
if not exist node_modules call npm install
call npm run preview
pause
