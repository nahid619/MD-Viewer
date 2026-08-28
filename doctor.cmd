@echo off
rem Prints everything worth knowing when a build fails.
rem Safe to double-click. Also writes doctor-report.txt next to this file.

cd /d "%~dp0"
title MD Viewer - doctor

call :report
call :report > "%~dp0doctor-report.txt" 2>&1

echo.
echo A copy of the above was saved to doctor-report.txt
echo.
pause
exit /b 0

:report
echo === link.exe on PATH (the FIRST one is what rustc will use) ===
where link 2>nul || echo   none found
echo.
echo === cl.exe (MSVC compiler) ===
where cl 2>nul || echo   none found
echo.
echo === Visual Studio installs ===
set "VSWHERE=%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe"
if exist "%VSWHERE%" (
  "%VSWHERE%" -latest -products * -property installationPath 2>nul
) else (
  echo   vswhere.exe not found - no Visual Studio detected
)
echo.
echo === toolchain versions ===
rustc -vV 2>nul || echo   rustc: not found
cargo -V 2>nul || echo   cargo: not found
node -v 2>nul || echo   node: not found
npm -v 2>nul || echo   npm: not found
echo.
echo === reading the first section ===
echo If the first link.exe lives under Git, MSYS2 or Cygwin - for example
echo   C:\Program Files\Git\usr\bin\link.exe
echo then that is your build failure. It is GNU coreutils' hard-link tool,
echo not a linker. Use dev.cmd or build.cmd, which put MSVC first.
echo.
echo If NO link.exe was found at all, install "Desktop development with C++"
echo from the Visual Studio Installer.
exit /b 0
