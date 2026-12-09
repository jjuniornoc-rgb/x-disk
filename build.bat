@echo off
cd /d "%~dp0"
call npm ci
call npm run dist
echo.
echo Pronto: veja a pasta dist\
pause
