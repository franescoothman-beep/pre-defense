@echo off
setlocal
cd /d "%~dp0"
node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 24 ? 0 : 1)"
if errorlevel 1 goto neednode
if not exist "node_modules\next\dist\bin\next" call npm ci --no-audit --no-fund
if errorlevel 1 goto failed
echo Open the Local address printed below when ready.
call npm run demo
if errorlevel 1 goto failed
exit /b 0
:neednode
echo Please install Node.js 24 with npm first.
pause
exit /b 1
:failed
echo Could not start the demo. Check the output above.
pause
exit /b 1
