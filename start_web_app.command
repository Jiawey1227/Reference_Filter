#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"

if [[ ! -x ".venv/bin/python" ]]; then
  echo "[ERROR] Python virtual environment not found."
  echo "Run the setup steps in README.md first."
  read -r -p "Press Enter to close..."
  exit 1
fi

if ! ".venv/bin/python" -c "import fastapi, uvicorn, multipart, pandas, openpyxl" >/dev/null 2>&1; then
  echo "[ERROR] Backend dependencies are missing."
  echo "Run: .venv/bin/python -m pip install -r requirements.txt"
  read -r -p "Press Enter to close..."
  exit 1
fi

if [[ ! -f "frontend/dist/index.html" ]]; then
  echo "[ERROR] The built frontend is missing: frontend/dist/index.html"
  echo "Use a Release ZIP or run: npm --prefix frontend run build"
  read -r -p "Press Enter to close..."
  exit 1
fi

URL="http://127.0.0.1:8000"
open "$URL" >/dev/null 2>&1 || true
exec ".venv/bin/python" -m uvicorn backend.app:app --host 127.0.0.1 --port 8000
