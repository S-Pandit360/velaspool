@echo off
cd /d "%~dp0"
echo ====================================================
echo  Deploy VelaSpool Website to Firebase Hosting
echo ====================================================
echo.
echo Step 1: Sign in with your Google account (if prompted)...
call npx -y firebase-tools@latest login
if errorlevel 1 (
  echo Login failed or cancelled.
  pause
  exit /b 1
)
echo.
echo Step 2: Deploying website\public to https://velaspool-app.web.app ...
call npx -y firebase-tools@latest deploy --only hosting --project velaspool-app
echo.
pause
