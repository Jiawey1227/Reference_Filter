from __future__ import annotations

import pandas as pd
import numpy as np
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, File, Form, HTTPException, UploadFile, Header
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel
from fastapi.staticfiles import StaticFiles
from typing_extensions import Annotated

from main import AuthenticationError, APIConnectionError, APIError, normalize_api_key, validate_qwen_connection

from screening import validate_settings
from . import credentials
from .config import MAX_UPLOAD_BYTES, PROVIDER_INFO
from .jobs import ACTIVE_STATUSES, JobBusyError, job_manager


app = FastAPI(title="AI Literature Scoring Web API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://127.0.0.1:5173",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class ApiKeyPayload(BaseModel):
    api_key: str


def resolve_key(value):
    clean = normalize_api_key(value)
    if clean:
        return clean
    try:
        return credentials.load_key()
    except Exception:
        raise HTTPException(status_code=503, detail="Cannot access the system credential store. Enter your API key manually.") from None


@app.get("/api/config/credential")
def credential_status():
    try:
        return {"saved": bool(credentials.load_key())}
    except Exception:
        raise HTTPException(status_code=503, detail="Cannot access the system credential store.") from None


@app.post("/api/config/credential")
def save_credential(payload: ApiKeyPayload, x_credential_action: str = Header(default="")):
    if x_credential_action != "save":
        raise HTTPException(status_code=400, detail="Invalid credential action")
    key = normalize_api_key(payload.api_key)
    if not key:
        raise HTTPException(status_code=400, detail="Enter an API key to save")
    try:
        credentials.save_key(key)
    except Exception:
        raise HTTPException(status_code=503, detail="Could not save the key in the system credential store.") from None
    return {"saved": True}


@app.delete("/api/config/credential")
def delete_credential(x_credential_action: str = Header(default="")):
    if x_credential_action != "delete":
        raise HTTPException(status_code=400, detail="Invalid credential action")
    try:
        credentials.clear_key()
    except Exception:
        raise HTTPException(status_code=503, detail="Could not remove the saved API key.") from None
    return {"saved": False}


@app.get("/api/provider")
def provider_info():
    return PROVIDER_INFO


@app.post("/api/config/test")
def test_config(payload: ApiKeyPayload):
    api_key = resolve_key(payload.api_key)
    if not api_key:
        raise HTTPException(status_code=400, detail="API Key is required")
    try:
        validate_qwen_connection(api_key)
    except AuthenticationError:
        raise HTTPException(status_code=401, detail="API Key is invalid or expired") from None
    except APIConnectionError:
        raise HTTPException(status_code=503, detail="Cannot connect to Qwen/DashScope API") from None
    except APIError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from None
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None
    return {"ok": True, "provider": PROVIDER_INFO}


@app.post("/api/jobs")
def create_job(
    file: Annotated[UploadFile, File()],
    topic: Annotated[str, Form()] = "",
    api_key: Annotated[str, Form()] = "",
    run_mode: Annotated[str, Form()] = "full",
    llm_min_score: Annotated[float, Form()] = 0.25,
    llm_max_score: Annotated[float, Form()] = 0.35,
    affiliation_enabled: Annotated[bool, Form()] = False,
    affiliation_keywords: Annotated[str, Form()] = "",
):
    if Path(file.filename or "").suffix.lower() != ".xlsx":
        raise HTTPException(status_code=400, detail="Only .xlsx files are supported")
    if file.size is not None and file.size > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="Excel file exceeds the 50 MB limit")
    clean_key = resolve_key(api_key)
    if not clean_key:
        raise HTTPException(status_code=400, detail="API Key is required")
    if run_mode not in {"full", "embedding_only", "llm_only"}:
        raise HTTPException(status_code=400, detail="Invalid run mode")
    if run_mode != "llm_only" and not topic.strip():
        raise HTTPException(status_code=400, detail="Topic is required")
    try:
        validate_settings(llm_min_score, llm_max_score, affiliation_enabled, affiliation_keywords)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None

    try:
        job = job_manager.create_job(
            upload_file=file.file,
            filename=file.filename or "input.xlsx",
            api_key=clean_key,
            topic=topic.strip(),
            run_mode=run_mode,
            batch_size=100,
            delay=0.0,
            llm_min_score=llm_min_score,
            llm_max_score=llm_max_score,
            llm_delay=0.0,
            affiliation_enabled=affiliation_enabled,
            affiliation_keywords=affiliation_keywords,
        )
    except JobBusyError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from None
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Could not read the Excel file: {exc}") from None
    return job.public()


def workbook_preview(path, lower, upper):
    validate_settings(lower, upper)
    with pd.ExcelFile(path) as book:
        frame = pd.read_excel(book)
        if "score" not in frame:
            raise ValueError("The score column is missing. Upload the scored workbook generated in step 1.")
        scores = pd.to_numeric(frame["score"], errors="coerce")
        if scores.isna().any() or not np.isfinite(scores).all() or not scores.between(-1, 1).all():
            raise ValueError("Scores must be finite numbers between -1 and 1.")
        scope = ""
        if "Settings" in book.sheet_names:
            settings = pd.read_excel(book, sheet_name="Settings")
            if {"Setting", "Value"}.issubset(settings.columns):
                values = settings.loc[settings["Setting"] == "screening_topic", "Value"].dropna()
                if len(values):
                    scope = str(values.iloc[0]).strip()
        if not scope:
            raise ValueError("The saved research scope is missing. Use the complete workbook downloaded in step 1.")
        decisions = frame["final_decision"].value_counts().to_dict() if "final_decision" in frame else {}
        sources = {}
        if "Details" in book.sheet_names:
            details = pd.read_excel(book, sheet_name="Details")
            if "decision_source" in details:
                sources = details["decision_source"].value_counts().to_dict()
        return {"topic": scope, "total": len(frame),
                "decisions": decisions, "sources": sources}


@app.post("/api/score-preview")
def preview_upload(file: Annotated[UploadFile, File()], lower: Annotated[float, Form()], upper: Annotated[float, Form()]):
    from io import BytesIO
    data = file.file.read(MAX_UPLOAD_BYTES + 1)
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="Excel file exceeds the 50 MB limit")
    try:
        return workbook_preview(BytesIO(data), lower, upper)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None


@app.get("/api/jobs/{job_id}/summary")
def job_summary(job_id: str, lower: float, upper: float):
    job = job_manager.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Task not found")
    if job.status != "completed" or not job.output_path.exists():
        raise HTTPException(status_code=409, detail="Result is not ready")
    try:
        return workbook_preview(job.output_path, lower, upper)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None


class ContinuePayload(BaseModel):
    api_key: str = ""
    lower: float
    upper: float


@app.post("/api/jobs/{job_id}/continue")
def continue_job(job_id: str, payload: ContinuePayload):
    source = job_manager.get(job_id)
    if not source:
        raise HTTPException(status_code=404, detail="Original task not found. Please generate scores again.")
    if source.status != "completed" or source.run_mode != "embedding_only" or not source.output_path.exists():
        raise HTTPException(status_code=409, detail="A completed score-generation task is required")
    try:
        validate_settings(payload.lower, payload.upper)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None
    api_key = resolve_key(payload.api_key) or source.api_key
    if not api_key:
        raise HTTPException(status_code=400, detail="Enter an API key to continue review.")
    with source.output_path.open("rb") as scored_file:
        try:
            job = job_manager.create_job(
                upload_file=scored_file, filename="scores.xlsx", api_key=api_key,
                topic=source.topic, run_mode="llm_only", batch_size=100, delay=0.0,
                llm_min_score=payload.lower, llm_max_score=payload.upper,
                llm_delay=0.0,
                affiliation_enabled=source.affiliation_enabled,
                affiliation_keywords=source.affiliation_keywords,
                source_job_id=source.id,
            )
        except JobBusyError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from None
    return job.public()


@app.get("/api/jobs")
def list_jobs():
    return [job.public() for job in job_manager.list()]


@app.get("/api/jobs/{job_id}")
def get_job(job_id: str):
    job = job_manager.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    return job.public()


@app.post("/api/jobs/{job_id}/retry")
def retry_job(
    job_id: str,
    api_key: Annotated[str, Form()] = "",
    lower: Annotated[Optional[float], Form()] = None,
    upper: Annotated[Optional[float], Form()] = None,
):
    source = job_manager.get(job_id)
    if not source:
        raise HTTPException(status_code=404, detail="Task not found")
    if not source.input_path.exists():
        raise HTTPException(status_code=409, detail="The original input file is no longer available")
    if (lower is None) != (upper is None):
        raise HTTPException(status_code=400, detail="Provide both lower and upper thresholds")
    retry_lower = source.llm_min_score if lower is None else lower
    retry_upper = source.llm_max_score if upper is None else upper
    if source.run_mode == "llm_only":
        try:
            validate_settings(retry_lower, retry_upper)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from None
    clean_key = source.api_key or resolve_key(api_key)
    with source.input_path.open("rb") as source_file:
        try:
            job = job_manager.create_job(
                upload_file=source_file,
                filename="input.xlsx",
                api_key=clean_key,
                topic=source.topic,
                run_mode=source.run_mode,
                batch_size=source.batch_size,
                delay=source.delay,
                llm_min_score=retry_lower,
                llm_max_score=retry_upper,
                llm_delay=source.llm_delay,
                affiliation_enabled=source.affiliation_enabled,
                affiliation_keywords=source.affiliation_keywords,
                source_job_id=source.id,
            )
        except JobBusyError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from None
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from None
    return job.public()


class TaskEdit(BaseModel):
    name: Optional[str] = None
    starred: Optional[bool] = None


@app.patch("/api/jobs/{job_id}")
def edit_task(job_id: str, edit: TaskEdit):
    if edit.name is not None and not 1 <= len(edit.name.strip()) <= 120:
        raise HTTPException(status_code=400, detail="Use a task name of 1 to 120 characters")
    job = job_manager.edit(job_id, edit.name, edit.starred)
    if not job:
        raise HTTPException(status_code=404, detail="Task not found")
    return job.public()


@app.delete("/api/jobs/{job_id}")
def delete_job(job_id: str):
    try:
        deleted = job_manager.delete(job_id)
    except JobBusyError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from None
    if not deleted:
        raise HTTPException(status_code=404, detail="Task not found")
    return {"deleted": True}


@app.post("/api/jobs/{job_id}/cancel")
def cancel_job(job_id: str):
    job = job_manager.cancel(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    if job.status not in ACTIVE_STATUSES and not job.cancel_event.is_set():
        return job.public()
    return job.public()


@app.get("/api/jobs/{job_id}/download")
def download_job(job_id: str):
    job = job_manager.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    if job.status != "completed" or not job.output_path.exists():
        raise HTTPException(status_code=409, detail="Result is not ready")
    return FileResponse(
        path=str(job.output_path),
        filename=f"{job_id}_result.xlsx",
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )


DIST_DIR = Path(__file__).resolve().parents[1] / "frontend" / "dist"
if DIST_DIR.joinpath("index.html").exists():
    app.mount("/assets", StaticFiles(directory=DIST_DIR / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    def serve_frontend(path: str):
        if path.startswith("api/"):
            raise HTTPException(status_code=404, detail="Not found")
        candidate = (DIST_DIR / path).resolve()
        if DIST_DIR.resolve() in candidate.parents and candidate.is_file():
            return FileResponse(candidate)
        return FileResponse(DIST_DIR / "index.html")
