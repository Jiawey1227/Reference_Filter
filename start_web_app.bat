@echo off
setlocal

set "ROOT=%~dp0"
set "APP_URL=http://127.0.0.1:8000"

cd /d "%ROOT%"

if not exist ".venv\Scripts\python.exe" (
  echo [ERROR] Python virtual environment not found.
  echo Run the setup steps in README.md first.
  pause
  exit /b 1
)

".venv\Scripts\python.exe" -c "import fastapi, uvicorn, multipart, pandas, openpyxl" >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Backend dependencies are missing.
  echo Run: .venv\Scripts\python.exe -m pip install -r requirements.txt
  pause
  exit /b 1
)

if not exist "frontend\dist\index.html" (
  echo [ERROR] The built frontend is missing: frontend\dist\index.html
  echo Use a Release ZIP or run: npm --prefix frontend run build
  pause
  exit /b 1
)

echo Starting Author Scope Screening at %APP_URL%
start "" "%APP_URL%"
".venv\Scripts\python.exe" -m uvicorn backend.app:app --host 127.0.0.1 --port 8000

endlocal
