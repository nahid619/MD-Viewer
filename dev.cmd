@echo off
rem Run MD Viewer in development with the MSVC linker guaranteed to win on PATH.
rem Safe to double-click: this window stays open whatever happens.

cd /d "%~dp0"
title MD Viewer - dev

echo ============================================================
echo  MD Viewer - development build
echo ============================================================
echo.

call "%~dp0scripts\msvc-env.cmd"
if not defined MSVC_ENV_OK (
  echo.
  echo [dev] Could not set up the MSVC build environment - see above.
  echo [dev] See TROUBLESHOOTING.md for the fix.
  echo.
  pause
  exit /b 1
)
echo.

where npm >nul 2>nul
if errorlevel 1 (
  echo [dev] npm was not found on PATH. Install Node.js LTS from https://nodejs.org
  echo.
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo [dev] Installing npm packages, this happens once...
  call npm install
  if errorlevel 1 (
    echo.
    echo [dev] npm install failed - see above.
    echo.
    pause
    exit /b 1
  )
  echo.
)

echo [dev] Starting Tauri. First run compiles the whole Rust tree and can take
echo [dev] several minutes. The app window opens on its own when it is ready.
echo [dev] Press Ctrl+C here to stop.
echo.

call npm run tauri:dev

echo.
echo ============================================================
echo  Dev session ended (exit code %ERRORLEVEL%).
echo  Scroll up to read any error before closing this window.
echo ============================================================
pause
