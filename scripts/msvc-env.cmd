@echo off
rem ---------------------------------------------------------------------------
rem  Puts the MSVC toolchain at the FRONT of PATH for the calling shell.
rem  Sets MSVC_ENV_OK=1 on success. Never calls exit, so a failure here cannot
rem  close the parent window.
rem
rem  STYLE NOTE: this script branches with labels rather than parenthesised
rem  if-blocks on purpose. cmd.exe expands %VARS% while PARSING a block, so a
rem  path containing "(x86)" injects a stray ")" that closes the block early
rem  and kills the whole script with no message. Labels have no such trap.
rem ---------------------------------------------------------------------------

set "MSVC_ENV_OK="
set "VSWHERE=%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe"

if not exist "%VSWHERE%" goto :no_vswhere

set "VSPATH="
for /f "usebackq tokens=*" %%i in (`"%VSWHERE%" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath`) do set "VSPATH=%%i"

if not defined VSPATH goto :no_cpp

set "VCVARS=%VSPATH%\VC\Auxiliary\Build\vcvars64.bat"
if not exist "%VCVARS%" goto :no_x64

echo [msvc-env] Visual Studio: "%VSPATH%"
call "%VCVARS%"
if errorlevel 1 goto :vcvars_failed

set "LINKPATH="
for /f "delims=" %%l in ('where link 2^>nul') do if not defined LINKPATH set "LINKPATH=%%l"
if not defined LINKPATH goto :no_linker

echo [msvc-env] Linker in use: "%LINKPATH%"
echo "%LINKPATH%" | find /i "\Git\" >nul && echo [msvc-env] WARNING: that is Git's coreutils link, not MSVC's.
echo "%LINKPATH%" | find /i "msys" >nul && echo [msvc-env] WARNING: that is an MSYS2 link, not MSVC's.
set "MSVC_ENV_OK=1"
goto :eof

:no_vswhere
echo [msvc-env] vswhere.exe not found at:
echo [msvc-env]   "%VSWHERE%"
echo [msvc-env] No Visual Studio or Build Tools install was detected.
goto :how_to_install

:no_cpp
echo [msvc-env] Visual Studio is present, but without the x64 C++ toolchain.
goto :how_to_install

:no_x64
echo [msvc-env] Found Visual Studio at "%VSPATH%"
echo [msvc-env] but vcvars64.bat is missing, so the x64 C++ tools are absent.
goto :how_to_install

:vcvars_failed
echo [msvc-env] vcvars64.bat reported an error. Try repairing Visual Studio.
goto :eof

:no_linker
echo [msvc-env] No link.exe on PATH even after running vcvars64.
echo [msvc-env] The Visual Studio install looks incomplete - try Repair.
goto :eof

:how_to_install
echo.
echo [msvc-env] Rust needs the MSVC linker. Install it with either:
echo [msvc-env]
echo [msvc-env]   winget install -e --id Microsoft.VisualStudio.BuildTools
echo [msvc-env]     --override "--passive --wait --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
echo [msvc-env]
echo [msvc-env] ...or download "Build Tools for Visual Studio" from
echo [msvc-env] https://visualstudio.microsoft.com/downloads and tick the
echo [msvc-env] "Desktop development with C++" workload, Windows SDK included.
echo [msvc-env]
echo [msvc-env] Reboot afterwards, then run doctor.cmd to confirm.
goto :eof
