import io
import json
import tempfile
import time
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import patch

from backend.jobs import JobBusyError, JobManager
from tests.helpers import xlsx_bytes


class BackendJobManagerTests(unittest.TestCase):
    def test_job_completes_and_exposes_download_ready(self):
        with tempfile.TemporaryDirectory() as tmp:
            manager = JobManager(Path(tmp))

            def fake_score(**kwargs):
                Path(kwargs["output_file"]).write_bytes(b"result")
                kwargs["progress_callback"](100, "done", done=True)
                return kwargs["output_file"]

            with patch("backend.jobs.qwen_ai_score_ref_column", side_effect=fake_score):
                job = manager.create_job(
                    upload_file=io.BytesIO(xlsx_bytes()),
                    filename="input.xlsx",
                    api_key="key",
                    topic="topic",
                    run_mode="full",
                    batch_size=100,
                    delay=0,
                    llm_min_score=0.25,
                    llm_max_score=0.35,
                )
                self._wait_for(lambda: manager.get(job.id).status == "completed")

            public = manager.get(job.id).public()
            self.assertEqual(public["status"], "completed")
            self.assertTrue(public["download_ready"])
            self.assertEqual(public["progress"], 100)

    def test_job_can_be_cancelled(self):
        with tempfile.TemporaryDirectory() as tmp:
            manager = JobManager(Path(tmp))

            def fake_score(**kwargs):
                kwargs["progress_callback"](10, "started")
                for _ in range(50):
                    if kwargs["cancel_check"]():
                        return None
                    time.sleep(0.01)
                return kwargs["output_file"]

            with patch("backend.jobs.qwen_ai_score_ref_column", side_effect=fake_score):
                job = manager.create_job(
                    upload_file=io.BytesIO(xlsx_bytes()),
                    filename="input.xlsx",
                    api_key="key",
                    topic="topic",
                    run_mode="embedding_only",
                    batch_size=100,
                    delay=0,
                    llm_min_score=0.25,
                    llm_max_score=0.35,
                )
                manager.cancel(job.id)
                self._wait_for(lambda: manager.get(job.id).status == "cancelled")

            public = manager.get(job.id).public()
            self.assertEqual(public["status"], "cancelled")
            self.assertFalse(public["download_ready"])

    def test_running_jobs_become_interrupted_after_reload(self):
        with tempfile.TemporaryDirectory() as tmp:
            job_dir = Path(tmp) / "saved-job"
            job_dir.mkdir()
            (job_dir / "input.xlsx").write_bytes(xlsx_bytes())
            record = {
                "id": "saved-job",
                "input_name": "input.xlsx",
                "output_name": "result.xlsx",
                "topic": "topic",
                "run_mode": "full",
                "batch_size": 100,
                "delay": 0,
                "llm_min_score": 0.25,
                "llm_max_score": 0.35,
                "llm_batch_size": 50,
                "llm_delay": 0,
                "affiliation_enabled": False,
                "affiliation_keywords": "",
                "status": "running",
                "progress": 40,
                "message": "Working",
                "logs": ["Working"],
                "created_at": datetime.now().isoformat(timespec="seconds"),
                "updated_at": datetime.now().isoformat(timespec="seconds"),
            }
            (job_dir / "job.json").write_text(json.dumps(record), encoding="utf-8")

            manager = JobManager(Path(tmp))
            restored = manager.get("saved-job")

            self.assertEqual(restored.status, "interrupted")
            self.assertEqual(restored.message, "Interrupted by backend restart")
            self.assertEqual(restored.api_key, "")

    def test_finished_jobs_expire_from_last_update(self):
        with tempfile.TemporaryDirectory() as tmp:
            job_dir = Path(tmp) / "expired-job"
            job_dir.mkdir()
            (job_dir / "input.xlsx").write_bytes(xlsx_bytes())
            old = (datetime.now() - timedelta(days=8)).isoformat(timespec="seconds")
            record = {
                "id": "expired-job",
                "input_name": "input.xlsx",
                "output_name": "result.xlsx",
                "topic": "topic",
                "run_mode": "full",
                "batch_size": 100,
                "delay": 0,
                "llm_min_score": 0.25,
                "llm_max_score": 0.35,
                "status": "completed",
                "progress": 100,
                "message": "Completed",
                "created_at": old,
                "updated_at": old,
            }
            (job_dir / "job.json").write_text(json.dumps(record), encoding="utf-8")

            manager = JobManager(Path(tmp))

            self.assertIsNone(manager.get("expired-job"))
            self.assertFalse(job_dir.exists())

    def test_only_one_active_job_and_finished_jobs_can_be_deleted(self):
        with tempfile.TemporaryDirectory() as tmp:
            manager = JobManager(Path(tmp))

            def slow_score(**kwargs):
                for _ in range(100):
                    if kwargs["cancel_check"]():
                        return None
                    time.sleep(0.01)
                return kwargs["output_file"]

            with patch("backend.jobs.qwen_ai_score_ref_column", side_effect=slow_score):
                job = manager.create_job(
                    upload_file=io.BytesIO(xlsx_bytes()),
                    filename="input.xlsx",
                    api_key="key",
                    topic="topic",
                    run_mode="embedding_only",
                    batch_size=100,
                    delay=0,
                    llm_min_score=0.25,
                    llm_max_score=0.35,
                )
                with self.assertRaises(JobBusyError):
                    manager.create_job(
                        upload_file=io.BytesIO(xlsx_bytes()),
                        filename="input.xlsx",
                        api_key="key",
                        topic="second",
                        run_mode="embedding_only",
                        batch_size=100,
                        delay=0,
                        llm_min_score=0.25,
                        llm_max_score=0.35,
                    )
                manager.cancel(job.id)
                self._wait_for(lambda: manager.get(job.id).status == "cancelled")

            self.assertTrue(manager.delete(job.id))
            self.assertIsNone(manager.get(job.id))

    def test_rejects_xls_and_missing_required_columns(self):
        with tempfile.TemporaryDirectory() as tmp:
            manager = JobManager(Path(tmp))
            with self.assertRaisesRegex(ValueError, r"\.xlsx"):
                manager.create_job(
                    upload_file=io.BytesIO(b"legacy"),
                    filename="input.xls",
                    api_key="key",
                    topic="topic",
                    run_mode="full",
                    batch_size=100,
                    delay=0,
                    llm_min_score=0.25,
                    llm_max_score=0.35,
                )
            with self.assertRaisesRegex(ValueError, "Email"):
                manager.create_job(
                    upload_file=io.BytesIO(xlsx_bytes([{"Article": "Missing email"}])),
                    filename="input.xlsx",
                    api_key="key",
                    topic="topic",
                    run_mode="full",
                    batch_size=100,
                    delay=0,
                    llm_min_score=0.25,
                    llm_max_score=0.35,
                )

    def _wait_for(self, predicate, timeout=3):
        deadline = time.time() + timeout
        while time.time() < deadline:
            if predicate():
                return
            time.sleep(0.02)
        self.fail("condition was not met before timeout")


if __name__ == "__main__":
    unittest.main()
