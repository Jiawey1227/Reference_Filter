# Author Scope Screening

Author Scope Screening is a local web application for preliminary screening of author or article records against a Special Issue research scope. It combines embedding similarity, configurable thresholds, and optional LLM review while leaving the final editorial decision with the user.

The application is designed for local use. It does not send invitations, evaluate author prestige, or aggregate an author's complete publication history.

## Status

This repository is preparing a `0.1.3` private preview. The public release requires organizational approval, a sensitive-content audit, and a clean Git history.

Before changing repository visibility, run:

```bash
./scripts/audit_public_release.sh
```

## Requirements

- Python 3.12
- Node.js 24 for development and frontend builds only
- An Alibaba Cloud Model Studio API key from the China (Beijing) region

Release ZIP packages include the built frontend. End users do not need Node.js when using a Release ZIP.

中文快速开始：[README.zh-CN.md](README.zh-CN.md)

## Setup

```bash
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
npm --prefix frontend ci
```

Windows PowerShell:

```powershell
py -3.12 -m venv .venv
.venv\Scripts\python.exe -m pip install --upgrade pip
.venv\Scripts\python.exe -m pip install -r requirements.txt
npm --prefix frontend ci
```

## Development

Start the backend:

```bash
source .venv/bin/activate
python -m uvicorn backend.app:app --reload --host 127.0.0.1 --port 8000
```

Start the frontend in another terminal:

```bash
cd frontend
npm run dev -- --host 127.0.0.1
```

Open `http://127.0.0.1:5173`.

## Production-Style Local Run

Build the frontend once:

```bash
npm --prefix frontend run build
```

Then run the single FastAPI service:

```bash
source .venv/bin/activate
python -m uvicorn backend.app:app --host 127.0.0.1 --port 8000
```

Open `http://127.0.0.1:8000`. The backend serves the built frontend and API from the same port.

Windows users can run `start_web_app.bat`. macOS users can run `start_web_app.command`.

## API Key

Create a standard pay-as-you-go Model Studio API key in China (Beijing). Do not use an Alibaba Cloud AccessKey or a Coding Plan key.

The key can be used for the current session or saved in the operating system credential store. It is not written to browser storage, job metadata, or result files. API usage may incur charges on the account that owns the key.

## Input

Upload an `.xlsx` workbook up to 50 MB and 50,000 records.

| Column | Requirement |
|---|---|
| `Email` | Required and non-empty for every record |
| `Article` | Required and non-empty for every record |
| `Keywords` | Optional research context |
| `Abstract` | Optional research context |
| `Affiliation` | Optional institution keyword highlighting |
| Other columns | Preserved in the output but not used by the screening model |

Only one task can run at a time.

## Workflow

1. **Generate Scores for Calibration** calculates similarity scores without applying thresholds.
2. Review the score distribution and choose lower and upper thresholds.
3. **Review Borderline Records** sends only records between the thresholds to the LLM.
4. Later lists using the same scope can reuse the saved thresholds.

When a scored workbook contains a `Settings` sheet, its saved research scope is authoritative for AI review.

## Output

The output workbook contains:

- `Results`: original input columns plus score and, after AI review, final decision and screening reason
- `Details`: decision source, confidence, and related audit fields
- `Settings`: scope, thresholds, and affiliation configuration

Decision labels are:

- `in scope`
- `out of scope`
- `need manual check`
- `not reviewed`

`scope_confidence` uses `high`, `medium`, `low`, or `judged by score`.

## Task Data

Tasks are stored under `runtime/jobs/`. Job metadata and result files are retained for 7 days from their last update. Running jobs become `interrupted` after a backend restart and can be retried from their original input and settings.

Use **Delete Finished** in the application to remove completed, failed, cancelled, or interrupted tasks. `runtime/`, `cache/`, input spreadsheets, and generated results are excluded from Git.

## Security and Privacy

- The application binds to `127.0.0.1` by default and is not designed for public deployment.
- Research text and scope text are sent to DashScope for embeddings or LLM review.
- Affiliation keyword matching runs locally.
- The API key is stored only in memory for the running job or in the operating system credential store when explicitly saved.
- Do not commit real author lists, API keys, or internal course materials.

See [SECURITY.md](SECURITY.md) for reporting and audit guidance.

## Tests

```bash
.venv/bin/python -m unittest discover -s tests -v
npm --prefix frontend run build
npm audit --omit=dev --prefix frontend
```

The CI workflow runs backend tests, frontend builds, and launcher checks on Windows, macOS, and Linux. Production frontend dependencies are audited separately from Vite build-time dependencies.

## License

No open-source license has been applied yet. The repository must remain private until copyright and publication approval have been documented. After approval, the planned license is MIT.

## Standalone Windows application

Download `AuthorScopeScreening.exe` or extract the `windows-x64.zip` release asset and double-click the EXE. Python and Node.js are bundled; no separate installation is needed. Keep the console open while using the app. Data is stored under `%LOCALAPPDATA%\AuthorScopeScreening`. This preview is unsigned. The generic source ZIP still requires Python setup.
