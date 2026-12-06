@echo off
cd /d "%~dp0"
echo ====================================================
echo  Deploy VelaSpool Website to Firebase Hosting
echo ====================================================
echo.
call npx -y firebase-tools@latest login
call npx -y firebase-tools@latest deploy --only hosting
pause
