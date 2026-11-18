#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "== Git status =="
git status --short

echo
echo "== Files ever present in Git history =="
git log --all --name-only --pretty=format: \
  | sort -u \
  | grep -Ei '(^private/|\.pptx$|\.xlsx$|app_config\.json$|key\.txt$|\.env($|\.))' \
  || true

echo
echo "== Potential secrets or internal markers in current files =="
grep -RIlE \
  '(sk-[A-Za-z0-9_-]{20,}|LTAI[A-Za-z0-9]{12,}|AKID[A-Za-z0-9]{12,}|BEGIN (RSA |OPENSSH |EC )?PRIVATE KEY|confidential|内部|机密|汉口办公室)' \
  --exclude-dir=.git \
  --exclude-dir=.venv \
  --exclude-dir=node_modules \
  --exclude-dir=dist \
  --exclude-dir=runtime \
  --exclude-dir=cache \
  --exclude-dir=private \
  . || true

echo
echo "== Potential secrets or internal markers in Git history =="
for commit in $(git rev-list --all); do
  git grep -I -l -E \
    '(sk-[A-Za-z0-9_-]{20,}|LTAI[A-Za-z0-9]{12,}|AKID[A-Za-z0-9]{12,}|BEGIN (RSA |OPENSSH |EC )?PRIVATE KEY|confidential|内部|机密|汉口办公室)' \
    "$commit" -- . ':!private' ':!runtime' ':!cache' ':!tmp' 2>/dev/null || true
done | sort -u

echo
echo "== Release checklist =="
test -f SECURITY.md && echo "OK: SECURITY.md"
test -f CONTRIBUTING.md && echo "OK: CONTRIBUTING.md"
test -f README.md && echo "OK: README.md"
test -f frontend/dist/index.html && echo "OK: frontend build"
test -x start_web_app.command && echo "OK: macOS launcher"
test -f start_web_app.bat && echo "OK: Windows launcher"

if [[ ! -f LICENSE ]]; then
  echo "BLOCKED: no LICENSE until publication approval is documented"
fi
