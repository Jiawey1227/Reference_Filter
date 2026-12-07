$ErrorActionPreference = "Stop"
python -m PyInstaller --noconfirm --clean --onefile --console --name AuthorScopeScreening --add-data "frontend/dist;frontend/dist" --collect-all keyring --hidden-import keyring.backends.Windows --hidden-import win32timezone --hidden-import backend.worker desktop.py
if ($LASTEXITCODE -ne 0) { throw "Executable build failed" }
& dist/AuthorScopeScreening.exe --self-test
if ($LASTEXITCODE -ne 0) { throw "Executable smoke test failed" }
