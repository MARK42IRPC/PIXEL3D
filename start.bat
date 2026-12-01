@echo off
setlocal
chcp 65001 >nul
title PIXEL3D - 开发服务器
cd /d "%~dp0"
set "EXIT_CODE=0"

echo.
echo  PIXEL3D - 体素建模器
echo  =====================
echo.

where node >nul 2>nul
if errorlevel 1 goto no_node
where npm >nul 2>nul
if errorlevel 1 goto no_npm

for /f "delims=" %%v in ('node --version') do set "NODE_VERSION=%%v"
echo [信息] Node.js %NODE_VERSION%

node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit((a===20&&b>=19)||(a===22&&b>=12)||a>22?0:1)" >nul 2>nul
if errorlevel 1 goto old_node

if not exist "node_modules\.bin\vite.cmd" goto install
goto run

:install
echo [信息] 首次运行或依赖不完整，正在安装依赖...
call npm.cmd ci --include=dev
if errorlevel 1 goto install_failed
goto run

:run
echo [信息] 正在启动开发服务器，浏览器会自动打开...
echo [信息] 按 Ctrl+C 停止服务器。
echo.
call npm run dev -- --open
set "EXIT_CODE=%ERRORLEVEL%"
echo.
if not "%EXIT_CODE%"=="0" goto server_failed
echo [信息] 开发服务器已停止。
goto end

:server_failed
echo [错误] 开发服务器已退出，代码 %EXIT_CODE%。
echo 如果端口被占用，请关闭占用程序后重试。
goto end

:no_node
echo [错误] 没有找到 Node.js。
echo 请安装 Node.js 20.19+ 或 22.12+：https://nodejs.org/
goto end_fail

:no_npm
echo [错误] 没有找到 npm。请重新安装 Node.js。
goto end_fail

:old_node
echo [错误] Node.js 版本过低：%NODE_VERSION%
echo PIXEL3D 需要 Node.js 20.19+ 或 22.12+。
goto end_fail

:install_failed
echo.
echo [错误] 依赖安装失败。请检查网络后重试。
goto end_fail

:end_fail
echo.
pause
exit /b 1

:end
echo.
pause
exit /b %EXIT_CODE%
