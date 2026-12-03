from types import SimpleNamespace
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import pandas as pd
from fastapi.testclient import TestClient

from backend.app import app
from backend.jobs import job_manager
from tests.helpers import xlsx_bytes


class BackendApiTests(unittest.TestCase):
    def setUp(self):
        store_patch = patch("backend.app.credentials.load_key", return_value="")
        store_patch.start()
        self.addCleanup(store_patch.stop)
        job_manager.jobs.clear()
        self.tmp = tempfile.TemporaryDirectory()
        job_manager.jobs_dir = Path(self.tmp.name)
        job_manager.jobs_dir.mkdir(parents=True, exist_ok=True)
        self.client = TestClient(app)

    def tearDown(self):
        self.tmp.cleanup()

    def test_saved_key_is_used_without_exposing_it(self):
        with patch("backend.app.credentials.load_key", return_value="secret-key"), patch("backend.app.validate_qwen_connection") as validate:
            status = self.client.get("/api/config/credential")
            self.assertEqual(status.json(), {"saved": True})
            response = self.client.post("/api/config/test", json={"api_key": ""})
            self.assertEqual(response.status_code, 200)
            validate.assert_called_once_with("secret-key")
            self.assertNotIn("secret-key", response.text)

    def test_save_and_forget_key(self):
        with patch("backend.app.credentials.save_key") as save, patch("backend.app.credentials.clear_key") as clear:
            self.assertEqual(self.client.post("/api/config/credential", json={"api_key": "secret"}).status_code, 400)
            response = self.client.post("/api/config/credential", json={"api_key": "secret"}, headers={"X-Credential-Action": "save"})
            self.assertEqual(response.json(), {"saved": True})
            save.assert_called_once_with("secret")
            self.assertEqual(self.client.delete("/api/config/credential", headers={"X-Credential-Action": "delete"}).json(), {"saved": False})
            clear.assert_called_once()

    def test_continue_reuses_scored_file_and_original_settings(self):
        path = Path(self.tmp.name) / "scores.xlsx"
        path.write_bytes(b"scored workbook")
        source = SimpleNamespace(id="source", status="completed", run_mode="embedding_only", output_path=path,
                                 api_key="original-key", topic="original scope",
                                 affiliation_enabled=True, affiliation_keywords="cardiology")
        def create(**kwargs):
            self.assertEqual(kwargs["upload_file"].read(), b"scored workbook")
            self.assertEqual(kwargs["run_mode"], "llm_only")
            self.assertEqual(kwargs["topic"], "original scope")
            self.assertEqual(kwargs["llm_min_score"], 0.2)
            self.assertEqual(kwargs["llm_max_score"], 0.4)
            self.assertEqual(kwargs["api_key"], "original-key")
            return SimpleNamespace(public=lambda: {"id": "next"})
        with patch.object(job_manager, "get", return_value=source), patch.object(job_manager, "create_job", side_effect=create):
            response = self.client.post("/api/jobs/source/continue", json={"lower": .2, "upper": .4})
            self.assertEqual(response.json(), {"id": "next"})
            self.assertEqual(self.client.post("/api/jobs/source/continue", json={"lower": .5, "upper": .4}).status_code, 400)
            source.status = "running"
            self.assertEqual(self.client.post("/api/jobs/source/continue", json={"lower": .2, "upper": .4}).status_code, 409)

    def test_scored_import_validates_workbook_and_saved_scope(self):
        from io import BytesIO
        data = BytesIO()
        with pd.ExcelWriter(data, engine="openpyxl") as writer:
            pd.DataFrame({"score": [.1, .2, .3, .4, .5]}).to_excel(writer, index=False, sheet_name="Results")
            pd.DataFrame({"Setting": ["screening_topic"], "Value": ["heart"]}).to_excel(writer, index=False, sheet_name="Settings")
        response = self.client.post("/api/score-preview", data={"lower": .2, "upper": .4}, files={"file": ("scores.xlsx", data.getvalue())})
        self.assertEqual(response.status_code, 200)
        result = response.json()
        self.assertEqual(result["total"], 5)
        self.assertEqual(result["topic"], "heart")
        self.assertEqual(self.client.post("/api/score-preview", data={"lower": .4, "upper": .2}, files={"file": ("scores.xlsx", data.getvalue())}).status_code, 400)
        missing = BytesIO()
        pd.DataFrame({"score": [.2]}).to_excel(missing, index=False)
        self.assertEqual(self.client.post("/api/score-preview", data={"lower": .2, "upper": .4}, files={"file": ("scores.xlsx", missing.getvalue())}).status_code, 400)

    def test_provider_and_config_validation(self):
        provider = self.client.get("/api/provider")
        self.assertEqual(provider.status_code, 200)
        self.assertEqual(provider.json()["embedding_model"], "qwen3.7-text-embedding")

        missing = self.client.post("/api/config/test", json={"api_key": ""})
        self.assertEqual(missing.status_code, 400)

        with patch("backend.app.validate_qwen_connection", return_value=True):
            ok = self.client.post("/api/config/test", json={"api_key": "key"})
        self.assertEqual(ok.status_code, 200)
        self.assertTrue(ok.json()["ok"])

    def test_rejects_invalid_screening_settings(self):
        for settings in ({"llm_min_score": "nan"}, {"affiliation_enabled": "true", "affiliation_keywords": " "}):
            response = self.client.post("/api/jobs", data={"api_key": "key", "topic": "heart", **settings}, files={"file": ("input.xlsx", b"input")})
            self.assertEqual(response.status_code, 400)

    def test_job_lifecycle_and_download(self):
        def fake_score(**kwargs):
            self.assertTrue(kwargs["affiliation_enabled"])
            self.assertEqual(kwargs["affiliation_keywords"], "cardiology")
            Path(kwargs["output_file"]).write_bytes(b"result")
            kwargs["progress_callback"](100, "done", done=True)
            return kwargs["output_file"]

        with patch("backend.jobs.run_score", side_effect=fake_score):
            created = self.client.post(
                "/api/jobs",
                data={
                    "api_key": "key",
                    "topic": "topic",
                    "run_mode": "full",
                    "batch_size": "100",
                    "delay": "0",
                    "llm_min_score": "0.25",
                    "llm_max_score": "0.35",
                    "affiliation_enabled": "true",
                    "affiliation_keywords": "cardiology",
                },
                files={"file": ("input.xlsx", xlsx_bytes(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")},
            )
            self.assertEqual(created.status_code, 200)
            job_id = created.json()["id"]
            self._wait_for(lambda: self.client.get(f"/api/jobs/{job_id}").json()["status"] == "completed")

        status = self.client.get(f"/api/jobs/{job_id}")
        self.assertEqual(status.status_code, 200)
        self.assertTrue(status.json()["download_ready"])

        download = self.client.get(f"/api/jobs/{job_id}/download")
        self.assertEqual(download.status_code, 200)
        self.assertEqual(download.content, b"result")

    def test_cancel_endpoint_requests_cancellation(self):
        def slow_score(**kwargs):
            for _ in range(50):
                if kwargs["cancel_check"]():
                    return None
                time.sleep(0.01)
            return kwargs["output_file"]

        with patch("backend.jobs.run_score", side_effect=slow_score):
            created = self.client.post(
                "/api/jobs",
                data={
                    "api_key": "key",
                    "topic": "topic",
                    "run_mode": "embedding_only",
                    "batch_size": "100",
                    "delay": "0",
                    "llm_min_score": "0.25",
                    "llm_max_score": "0.35",
                    "affiliation_enabled": "true",
                    "affiliation_keywords": "cardiology",
                },
                files={"file": ("input.xlsx", xlsx_bytes(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")},
            )
            self.assertEqual(created.status_code, 200)
            job_id = created.json()["id"]
            cancelled = self.client.post(f"/api/jobs/{job_id}/cancel")
            self.assertEqual(cancelled.status_code, 200)
            self._wait_for(lambda: self.client.get(f"/api/jobs/{job_id}").json()["status"] == "cancelled")

        status = self.client.get(f"/api/jobs/{job_id}").json()
        self.assertFalse(status["download_ready"])

    def test_job_list_retry_and_delete(self):
        created_ids = []

        def fake_score(**kwargs):
            Path(kwargs["output_file"]).write_bytes(b"result")
            kwargs["progress_callback"](100, "done", done=True)
            return kwargs["output_file"]

        with patch("backend.jobs.run_score", side_effect=fake_score):
            created = self.client.post(
                "/api/jobs",
                data={
                    "api_key": "key",
                    "topic": "topic",
                    "run_mode": "embedding_only",
                    "llm_min_score": "0.25",
                    "llm_max_score": "0.35",
                },
                files={"file": ("input.xlsx", xlsx_bytes(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")},
            )
            self.assertEqual(created.status_code, 200)
            source_id = created.json()["id"]
            created_ids.append(source_id)
            self._wait_for(lambda: self.client.get(f"/api/jobs/{source_id}").json()["status"] == "completed")

            listed = self.client.get("/api/jobs")
            self.assertEqual(listed.status_code, 200)
            self.assertEqual(listed.json()[0]["id"], source_id)

            retried = self.client.post(f"/api/jobs/{source_id}/retry")
            self.assertEqual(retried.status_code, 200)
            retry_id = retried.json()["id"]
            created_ids.append(retry_id)
            self._wait_for(lambda: self.client.get(f"/api/jobs/{retry_id}").json()["status"] == "completed")

        for job_id in created_ids:
            deleted = self.client.delete(f"/api/jobs/{job_id}")
            self.assertEqual(deleted.status_code, 200)
            self.assertEqual(self.client.get(f"/api/jobs/{job_id}").status_code, 404)

    def test_retry_llm_only_accepts_new_thresholds(self):
        input_path = Path(self.tmp.name) / "scores.xlsx"
        input_path.write_bytes(xlsx_bytes())
        source = SimpleNamespace(
            id="source",
            status="cancelled",
            run_mode="llm_only",
            input_path=input_path,
            output_path=Path(self.tmp.name) / "result.xlsx",
            api_key="original-key",
            topic="original scope",
            batch_size=100,
            delay=0,
            llm_min_score=0.25,
            llm_max_score=0.35,
            llm_batch_size=50,
            llm_delay=0,
            affiliation_enabled=False,
            affiliation_keywords="",
        )

        def create(**kwargs):
            self.assertEqual(kwargs["llm_min_score"], 0.1)
            self.assertEqual(kwargs["llm_max_score"], 0.5)
            return SimpleNamespace(public=lambda: {"id": "retried"})

        with patch.object(job_manager, "get", return_value=source), patch.object(job_manager, "create_job", side_effect=create):
            response = self.client.post(
                "/api/jobs/source/retry",
                data={"lower": "0.1", "upper": "0.5"},
            )
            missing_upper = self.client.post(
                "/api/jobs/source/retry",
                data={"lower": "0.1"},
            )
            invalid_range = self.client.post(
                "/api/jobs/source/retry",
                data={"lower": "0.5", "upper": "0.2"},
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(missing_upper.status_code, 400)
        self.assertEqual(invalid_range.status_code, 400)

    def test_end_to_end_score_review_and_download(self):
        def fake_score(**kwargs):
            output = Path(kwargs["output_file"])
            if kwargs["embedding_only"]:
                frame = pd.DataFrame({"Email": ["author@example.org"], "Article": ["paper"], "score": [0.3]})
            else:
                frame = pd.DataFrame({
                    "Email": ["author@example.org"],
                    "Article": ["paper"],
                    "score": [0.3],
                    "final_decision": ["need manual check"],
                    "screening_reason": ["Mocked review"],
                })
            frame.to_excel(output, index=False)
            kwargs["progress_callback"](100, "done", done=True)
            return str(output)

        with patch("backend.jobs.run_score", side_effect=fake_score):
            created = self.client.post(
                "/api/jobs",
                data={
                    "api_key": "key",
                    "topic": "Clinical artificial intelligence",
                    "run_mode": "embedding_only",
                    "llm_min_score": "0.25",
                    "llm_max_score": "0.35",
                },
                files={"file": ("input.xlsx", xlsx_bytes(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")},
            )
            self.assertEqual(created.status_code, 200)
            score_job_id = created.json()["id"]
            self._wait_for(lambda: self.client.get(f"/api/jobs/{score_job_id}").json()["status"] == "completed")

            review = self.client.post(
                f"/api/jobs/{score_job_id}/continue",
                json={"lower": 0.25, "upper": 0.35},
            )
            self.assertEqual(review.status_code, 200)
            review_job_id = review.json()["id"]
            self._wait_for(lambda: self.client.get(f"/api/jobs/{review_job_id}").json()["status"] == "completed")

        download = self.client.get(f"/api/jobs/{review_job_id}/download")
        self.assertEqual(download.status_code, 200)
        result_path = Path(self.tmp.name) / "downloaded.xlsx"
        result_path.write_bytes(download.content)
        result = pd.read_excel(result_path)
        self.assertEqual(result.final_decision.tolist(), ["need manual check"])

    def _wait_for(self, predicate, timeout=3):
        deadline = time.time() + timeout
        while time.time() < deadline:
            if predicate():
                return
            time.sleep(0.02)
        self.fail("condition was not met before timeout")


if __name__ == "__main__":
    unittest.main()
