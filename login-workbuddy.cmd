@echo off
chcp 65001 >nul
title WorkBuddy CLI - login
set TERM=xterm-256color
set CODEBUDDY_SKIP_GIT_BASH_CHECK=1
set NATIVE=%LOCALAPPDATA%\codebuddy\bin\codebuddy.exe
set LITE=%LOCALAPPDATA%\Programs\WorkBuddy\resources\app.asar.unpacked\cli\dist\codebuddy-lite-wb.mjs
if exist "%NATIVE%" (
  "%NATIVE%"
) else if exist "%LITE%" (
  node "%LITE%"
) else (
  echo CodeBuddy CLI not found.
  pause
  exit /b 1
)
echo.
echo CLI exited with code %ERRORLEVEL%
pause
