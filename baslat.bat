@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Ajan Ofisi
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js kurulu degil. https://nodejs.org adresinden kur, sonra tekrar dene.
  pause
  exit /b 1
)
start "" /min cmd /c "timeout /t 2 >nul & start http://localhost:4747"
node server.js
pause
