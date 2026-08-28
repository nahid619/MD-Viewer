@echo off
rem Produce the NSIS installer under src-tauri\target\release\bundle\nsis.
rem Safe to double-click: this window stays open whatever happens.

cd /d "%~dp0"
title MD Viewer - build installer

echo ============================================================
echo  MD Viewer - release build
echo ============================================================
echo.

call "%~dp0scripts\msvc-env.cmd"
if not defined MSVC_ENV_OK (
  echo.
  echo [build] Could not set up the MSVC build environment - see above.
  echo [build] See TROUBLESHOOTING.md for the fix.
  echo.
  pause
  exit /b 1
)
echo.

where npm >nul 2>nul
if errorlevel 1 (
  echo [build] npm was not found on PATH. Install Node.js LTS from https://nodejs.org
  echo.
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo [build] Installing npm packages, this happens once...
  call npm install
  if errorlevel 1 (
    echo.
    echo [build] npm install failed - see above.
    echo.
    pause
    exit /b 1
  )
  echo.
)

call npm run tauri:build
set "RC=%ERRORLEVEL%"

echo.
if "%RC%"=="0" (
  echo ============================================================
  echo  Done. Installer:
  echo  src-tauri\target\release\bundle\nsis\
  echo ============================================================
) else (
  echo ============================================================
  echo  Build failed with exit code %RC%. Scroll up for the error.
  echo  See TROUBLESHOOTING.md.
  echo ============================================================
)
pause
