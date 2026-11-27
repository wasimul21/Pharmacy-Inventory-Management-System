@echo off
cd /d "%~dp0"
if not exist public (
  echo ERROR: "public" folder not found next to this file. Copy your frontend folder here.
  pause
  exit /b 1
)
echo Installing packages...
call npm install
if errorlevel 1 ( echo npm install failed & pause & exit /b 1 )
echo Building the .exe installer...
call npm run dist
if errorlevel 1 ( echo Build failed & pause & exit /b 1 )
echo.
echo DONE. Installer is in the "dist" folder.
pause
