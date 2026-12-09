# Starts the Cyber Buddy web server. Run from PowerShell:  .\run_server.ps1
$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "backend")

if (-not (Get-Command python -ErrorAction SilentlyContinue)) {
    Write-Host "Python is not installed or not on PATH. Install it from https://www.python.org/downloads/" -ForegroundColor Red
    exit 1
}
if (-not (Test-Path "venv\Scripts\python.exe")) {
    Write-Host "First run: creating the Python environment..."
    python -m venv venv
}
Write-Host "Checking packages..."
& .\venv\Scripts\python.exe -m pip install -q -r requirements.txt

if (-not (Test-Path ".env")) {
    Copy-Item ".env.example" ".env"
    Write-Host "Created backend\.env from the template. Fill it in, then run this script again." -ForegroundColor Yellow
    exit 1
}

Write-Host ""
Write-Host "==================================================" -ForegroundColor DarkYellow
Write-Host "  CYBER BUDDY WEB SERVER" -ForegroundColor DarkYellow
Write-Host "  Website:  http://localhost:8000"
Write-Host "  API docs: http://localhost:8000/docs"
Write-Host "  Press Ctrl+C to stop."
Write-Host "==================================================" -ForegroundColor DarkYellow
& .\venv\Scripts\python.exe -m uvicorn app.main:app --host 0.0.0.0 --port 8000
