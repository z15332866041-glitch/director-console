@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo [导演台] 工作目录: %CD%
call pnpm run dev
pause
