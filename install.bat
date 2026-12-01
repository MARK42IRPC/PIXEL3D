@echo off
setlocal
set "INSTALL_EXIT=1"
set "INSTALL_PAUSE=1"

if /i "%~1"=="--no-pause" set "INSTALL_PAUSE=0"
if not "%~2"=="" goto usage
if not "%~1"=="" if "%INSTALL_PAUSE%"=="1" goto usage

pushd "%~dp0" || goto finish

where node.exe >nul 2>nul
if errorlevel 1 goto runtime_error
where npm.cmd >nul 2>nul
if errorlevel 1 goto runtime_error
node -e "const [major, minor] = process.versions.node.split('.').map(Number); process.exit(major >= 26 || major === 24 || (major === 22 && minor >= 12) ? 0 : 1)"
if errorlevel 1 goto runtime_error

echo [1/2] Installing PIXEL3D dependencies from package-lock.json...
call npm.cmd ci --include=dev
set "INSTALL_EXIT=%ERRORLEVEL%"
if not "%INSTALL_EXIT%"=="0" goto npm_error

echo [2/2] Building PIXEL3D...
call npm.cmd run build
set "INSTALL_EXIT=%ERRORLEVEL%"
if not "%INSTALL_EXIT%"=="0" goto npm_error

echo PIXEL3D is ready. Run start.bat to open it in your browser.
goto leave_project

:usage
echo Usage: install.bat [--no-pause]
exit /b 2

:runtime_error
echo [ERROR] PIXEL3D requires Node.js 22.12+, 24.x, or 26+ and npm.
echo Download Node.js from https://nodejs.org/ and run this script again.
goto leave_project

:npm_error
echo [ERROR] PIXEL3D installation failed with exit code %INSTALL_EXIT%.

:leave_project
popd
:finish
if "%INSTALL_PAUSE%"=="1" pause
exit /b %INSTALL_EXIT%
