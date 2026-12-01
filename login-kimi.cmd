@echo off
chcp 65001 >nul
title Kimi CLI - login
set KIMI=%LOCALAPPDATA%\kimi-cli\kimi.exe
if not exist "%KIMI%" (
  echo Kimi CLI not found at:
  echo   %KIMI%
  pause
  exit /b 1
)
if not defined KIMI_CLI_GIT_BASH_PATH (
  set "KIMI_CLI_GIT_BASH_PATH=%LOCALAPPDATA%\Programs\WorkBuddy\resources\vendor\PortableGit\bin\bash.exe"
)
echo Starting Kimi login (device code)...
"%KIMI%" login
echo.
echo Login exited with code %ERRORLEVEL%
pause
