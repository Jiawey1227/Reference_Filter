# v0.1.3 — Windows executable preview

Windows users can now download AuthorScopeScreening.exe directly or the windows-x64 ZIP. No Python or Node.js installation is required. Double-click the executable and wait for the browser to open; keep its console window open while working.

- Bundles the Python runtime, backend dependencies, and built frontend.
- Saves tasks and cache under %LOCALAPPDATA%\AuthorScopeScreening, separately from the executable.
- Opens the browser after the local service is ready; uses another local port if 8000 is busy.
- Tests the frozen executable on Windows, including frontend/API access, multiprocessing, and Excel export, before publishing.
- Includes the workflow and result improvements from v0.1.1.

The executable is unsigned. Internet access and a valid Model Studio API key are required for model calls. The generic source ZIP still requires Python setup; Windows users should choose the executable or windows-x64 ZIP.

Known limitation: unstarring a task whose last processing update was over seven days ago makes it eligible for deletion on the next task-list refresh. Download needed results before unstarring old tasks.
