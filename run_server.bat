@echo off
title Cyber Buddy web server
cd /d "%~dp0backend"

where python >nul 2>nul
if errorlevel 1 (
  echo Python is not installed or not on PATH. Install it from https://www.python.org/downloads/
  pause
  exit /b 1
)

if not exist venv\Scripts\python.exe (
  echo First run: creating the Python environment...
  python -m venv venv || (pause & exit /b 1)
)

echo Checking packages...
venv\Scripts\python.exe -m pip install -q -r requirements.txt || (pause & exit /b 1)

if not exist .env (
  copy .env.example .env >nul
  echo.
  echo Created backend\.env from the template.
  echo Open backend\.env, fill in the values, then run this file again.
  echo.
  pause
  exit /b 1
)

echo.
echo ==================================================
echo   CYBER BUDDY WEB SERVER
echo   Website:  http://localhost:8000
echo   API docs: http://localhost:8000/docs
echo   Press Ctrl+C to stop.
echo ==================================================
echo.
venv\Scripts\python.exe -m uvicorn app.main:app --host 0.0.0.0 --port 8000
pause
