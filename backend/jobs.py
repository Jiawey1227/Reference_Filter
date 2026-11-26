from __future__ import annotations

import json
import os
import shutil
import threading
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, BinaryIO

import pandas as pd

from .worker import run_score
from screening import prepare_research

from .config import JOB_RETENTION_DAYS, JOBS_DIR, MAX_JOB_RECORDS, MAX_UPLOAD_BYTES


ACTIVE_STATUSES = {"queued", "running"}
TERMINAL_STATUSES = {"completed", "failed", "cancelled", "interrupted"}


class JobBusyError(RuntimeError):
    pass


def _now() -> str:
    return datetime.now().isoformat(timespec="seconds")


@dataclass
class JobState:
    id: str
    input_path: Path
    output_path: Path
    api_key: str
    topic: str
    run_mode: str
    batch_size: int
    delay: float
    llm_min_score: float
    llm_max_score: float
    llm_batch_size: int = 3
    llm_delay: float = 0.0
    affiliation_enabled: bool = False
    affiliation_keywords: str = ""
    source_job_id: str | None = None
    name: str = ""
    starred: bool = False
    status: str = "queued"
    progress: float = 0.0
    message: str = "Queued"
    logs: list[str] = field(default_factory=list)
    error: str | None = None
    cancel_requested: bool = False
    created_at: str = field(default_factory=_now)
    updated_at: str = field(default_factory=_now)
    cancel_event: threading.Event = field(default_factory=threading.Event)

    def public(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "starred": self.starred,
            "status": self.status,
            "progress": round(float(self.progress), 2),
            "message": self.message,
            "logs": self.logs[-300:],
            "error": self.error,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
            "download_ready": self.status == "completed" and self.output_path.exists(),
            "topic": self.topic,
            "run_mode": self.run_mode,
            "llm_min_score": self.llm_min_score,
            "llm_max_score": self.llm_max_score,
            "affiliation_enabled": self.affiliation_enabled,
            "affiliation_keywords": self.affiliation_keywords,
            "source_job_id": self.source_job_id,
            "cancel_requested": self.cancel_requested,
            "input_name": self.input_path.name,
        }

    def record(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "starred": self.starred,
            "input_name": self.input_path.name,
            "output_name": self.output_path.name,
            "topic": self.topic,
            "run_mode": self.run_mode,
            "batch_size": self.batch_size,
            "delay": self.delay,
            "llm_min_score": self.llm_min_score,
            "llm_max_score": self.llm_max_score,
            "llm_batch_size": self.llm_batch_size,
            "llm_delay": self.llm_delay,
            "affiliation_enabled": self.affiliation_enabled,
            "affiliation_keywords": self.affiliation_keywords,
            "source_job_id": self.source_job_id,
            "status": self.status,
            "progress": self.progress,
            "message": self.message,
            "logs": self.logs[-300:],
            "error": self.error,
            "cancel_requested": self.cancel_requested,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
        }

    @classmethod
    def from_record(cls, job_dir: Path, record: dict[str, Any]) -> "JobState":
        status = str(record.get("status", "failed"))
        interrupted = status in ACTIVE_STATUSES
        if interrupted:
            status = "interrupted"
        return cls(
            id=str(record["id"]),
            name=record.get("name", ""),
            starred=record.get("starred", False),
            input_path=job_dir / str(record.get("input_name", "input.xlsx")),
            output_path=job_dir / str(record.get("output_name", "result.xlsx")),
            api_key="",
            topic=str(record.get("topic", "")),
            run_mode=str(record.get("run_mode", "full")),
            batch_size=int(record.get("batch_size", 100)),
            delay=float(record.get("delay", 0)),
            llm_min_score=float(record.get("llm_min_score", 0.25)),
            llm_max_score=float(record.get("llm_max_score", 0.35)),
            llm_batch_size=int(record.get("llm_batch_size", 3)),
            llm_delay=float(record.get("llm_delay", 0)),
            affiliation_enabled=bool(record.get("affiliation_enabled", False)),
            affiliation_keywords=str(record.get("affiliation_keywords", "")),
            source_job_id=record.get("source_job_id"),
            status=status,
            progress=float(record.get("progress", 0)),
            message=(
                "Interrupted by backend restart"
                if interrupted
                else str(record.get("message", "Recovered task"))
            ),
            logs=[str(line) for line in record.get("logs", [])],
            error=record.get("error"),
            cancel_requested=bool(record.get("cancel_requested", False)),
            created_at=str(record.get("created_at", _now())),
            updated_at=str(record.get("updated_at", _now())),
        )


def _copy_limited(source: BinaryIO, destination: Path, max_bytes: int) -> None:
    written = 0
    with destination.open("wb") as out:
        while chunk := source.read(1024 * 1024):
            written += len(chunk)
            if written > max_bytes:
                raise ValueError(f"Excel file exceeds the {max_bytes // (1024 * 1024)} MB limit")
            out.write(chunk)


class JobManager:
    def __init__(self, jobs_dir: Path = JOBS_DIR):
        self.jobs_dir = jobs_dir
        self.jobs: dict[str, JobState] = {}
        self.lock = threading.RLock()
        self._creating = False
        self.jobs_dir.mkdir(parents=True, exist_ok=True)
        self._load_jobs()
        self.cleanup_expired()

    def _job_file(self, job: JobState) -> Path:
        return self.jobs_dir / job.id / "job.json"

    def _persist_locked(self, job: JobState) -> None:
        path = self._job_file(job)
        path.parent.mkdir(parents=True, exist_ok=True)
        temp = path.with_suffix(".tmp")
        temp.write_text(json.dumps(job.record(), ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(temp, path)

    def _load_jobs(self) -> None:
        for path in sorted(self.jobs_dir.glob("*/job.json")):
            try:
                record = json.loads(path.read_text(encoding="utf-8"))
                job = JobState.from_record(path.parent, record)
                if not job.input_path.exists():
                    continue
                self.jobs[job.id] = job
                if record.get("status") in ACTIVE_STATUSES:
                    job.updated_at = _now()
                    self._persist_locked(job)
            except (OSError, ValueError, KeyError, TypeError, json.JSONDecodeError):
                continue

    def create_job(
        self,
        *,
        upload_file: BinaryIO,
        filename: str,
        api_key: str,
        topic: str,
        run_mode: str,
        batch_size: int,
        delay: float,
        llm_min_score: float,
        llm_max_score: float,
        llm_batch_size: int = 3,
        llm_delay: float = 0.0,
        affiliation_enabled: bool = False,
        affiliation_keywords: str = "",
        source_job_id: str | None = None,
    ) -> JobState:
        suffix = Path(filename or "input.xlsx").suffix.lower()
        if suffix != ".xlsx":
            raise ValueError("Only .xlsx files are supported")

        with self.lock:
            if self._creating or any(job.status in ACTIVE_STATUSES for job in self.jobs.values()):
                raise JobBusyError("Another task is already running")
            self._creating = True

        job_id = uuid.uuid4().hex
        job_dir = self.jobs_dir / job_id
        input_path = job_dir / "input.xlsx"
        output_path = job_dir / "result.xlsx"
        try:
            job_dir.mkdir(parents=True, exist_ok=False)
            _copy_limited(upload_file, input_path, MAX_UPLOAD_BYTES)
            with pd.ExcelFile(input_path) as book:
                workbook = pd.read_excel(book)
                if run_mode == "llm_only":
                    if "Settings" in book.sheet_names:
                        settings = pd.read_excel(book, sheet_name="Settings")
                        if {"Setting", "Value"}.issubset(settings.columns):
                            scopes = settings.loc[settings["Setting"] == "screening_topic", "Value"]
                            if len(scopes) and pd.notna(scopes.iloc[0]) and str(scopes.iloc[0]).strip():
                                topic = str(scopes.iloc[0]).strip()
                    if not topic.strip():
                        raise ValueError("Choose a scored workbook from Step 1 with a saved research scope.")
            if len(workbook) > MAX_JOB_RECORDS:
                raise ValueError(f"Excel file exceeds the {MAX_JOB_RECORDS:,} record limit")
            prepare_research(workbook)

            job = JobState(
                id=job_id,
                input_path=input_path,
                output_path=output_path,
                api_key=api_key,
                topic=topic,
                run_mode=run_mode,
                batch_size=batch_size,
                delay=delay,
                llm_min_score=llm_min_score,
                llm_max_score=llm_max_score,
                llm_batch_size=llm_batch_size,
                llm_delay=llm_delay,
                affiliation_enabled=affiliation_enabled,
                affiliation_keywords=affiliation_keywords,
                source_job_id=source_job_id,
            )
            with self.lock:
                self.jobs[job_id] = job
                self._persist_locked(job)
        except Exception:
            shutil.rmtree(job_dir, ignore_errors=True)
            raise
        finally:
            with self.lock:
                self._creating = False

        thread = threading.Thread(target=self._run_job, args=(job,), daemon=True)
        thread.start()
        return job

    def get(self, job_id: str) -> JobState | None:
        with self.lock:
            return self.jobs.get(job_id)

    def list(self) -> list[JobState]:
        self.cleanup_expired()
        with self.lock:
            return sorted(self.jobs.values(), key=lambda job: job.updated_at, reverse=True)

    def cancel(self, job_id: str) -> JobState | None:
        with self.lock:
            job = self.jobs.get(job_id)
            if job and job.status in ACTIVE_STATUSES and not job.cancel_requested:
                job.cancel_event.set()
                self._update(job, message="Cancellation requested", cancel_requested=True)
            return job

    def edit(self, job_id, name, starred):
        with self.lock:
            job = self.jobs.get(job_id)
            if job:
                if name is not None:
                    job.name = name.strip()
                if starred is not None:
                    job.starred = starred
                self._persist_locked(job)
            return job

    def delete(self, job_id: str) -> bool:
        with self.lock:
            job = self.jobs.get(job_id)
            if not job:
                return False
            if job.status in ACTIVE_STATUSES:
                raise JobBusyError("Cancel the running task before deleting it")
            self.jobs.pop(job_id, None)
        shutil.rmtree(self.jobs_dir / job_id, ignore_errors=True)
        return True

    def cleanup_expired(self) -> None:
        cutoff = datetime.now() - timedelta(days=JOB_RETENTION_DAYS)
        expired: list[str] = []
        with self.lock:
            for job in list(self.jobs.values()):
                if job.starred or job.status in ACTIVE_STATUSES:
                    continue
                try:
                    updated = datetime.fromisoformat(job.updated_at)
                except ValueError:
                    continue
                if updated < cutoff:
                    expired.append(job.id)
        with self.lock:
            for job_id in expired:
                job = self.jobs.get(job_id)
                if job and not job.starred:
                    self.delete(job_id)
        with self.lock:
            known = set(self.jobs)
        for child in self.jobs_dir.iterdir():
            if not child.is_dir() or child.name in known:
                continue
            try:
                modified = datetime.fromtimestamp(child.stat().st_mtime)
            except OSError:
                continue
            if modified < cutoff:
                shutil.rmtree(child, ignore_errors=True)

    def _update(
        self,
        job: JobState,
        *,
        status: str | None = None,
        progress: float | None = None,
        message: str | None = None,
        error: str | None = None,
        cancel_requested: bool | None = None,
    ) -> None:
        with self.lock:
            if job.cancel_requested:
                if status in TERMINAL_STATUSES:
                    status, message, error, progress = "cancelled", "Job cancelled", None, None
                else:
                    return
            if status:
                job.status = status
            if progress is not None:
                job.progress = max(0.0, min(100.0, float(progress)))
            if message:
                job.message = message
                job.logs.append(message)
                job.logs = job.logs[-300:]
            if error:
                job.error = error
                job.logs.append(error)
                job.logs = job.logs[-300:]
            if cancel_requested is not None:
                job.cancel_requested = cancel_requested
            job.updated_at = _now()
            self._persist_locked(job)

    def _run_job(self, job: JobState) -> None:
        self._update(job, status="running", progress=0, message="Job started")

        def progress_callback(progress, status, done=False):
            self._update(job, progress=progress, message=status)
            if done:
                self._update(job, progress=100, message=status)

        def cancel_check():
            return job.cancel_event.is_set()

        try:
            embedding_only = job.run_mode == "embedding_only"
            llm_only = job.run_mode == "llm_only"
            result = run_score(
                input_file=str(job.input_path),
                output_file=str(job.output_path),
                api_key=job.api_key,
                topic=job.topic,
                batch_size=job.batch_size,
                delay=job.delay,
                llm_auto_exclude_threshold=job.llm_min_score,
                llm_score_threshold=job.llm_max_score,
                llm_batch_size=job.llm_batch_size,
                llm_delay=job.llm_delay,
                embedding_only=embedding_only,
                llm_only=llm_only,
                progress_callback=progress_callback,
                cancel_check=cancel_check,
                affiliation_enabled=job.affiliation_enabled,
                affiliation_keywords=job.affiliation_keywords,
            )

            if job.cancel_event.is_set() or result is None:
                self._update(job, status="cancelled", message="Job cancelled")
                return

            self._update(job, status="completed", progress=100, message="Job completed")
        except Exception as exc:
            self._update(job, status="failed", error=str(exc), message="Job failed")


job_manager = JobManager()
