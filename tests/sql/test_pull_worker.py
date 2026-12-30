"""V3-P1-T04: pull-mode SQL worker lifecycle, lease-bound input and safe drain."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch

from codenavi_sql.contracts.errors import ConfigurationError, JudgeError
from codenavi_sql.execution.slots import SlotConfig
from codenavi_sql.transport.pull_worker import (
    INFRA_SE,
    ManifestLookupError,
    PullWorker,
    PullWorkerConfig,
    build_execution_job,
    find_manifest,
    run_pull_worker,
)
from codenavi_sql.transport.spring_bridge import SpringBridgeError

TASK_ID = "01950000-0000-7000-8000-0000000009b1"
LEASE = "a" * 64
RECORD_ID = "01950000-0000-7000-8000-0000000009b2"
SOURCE = "SELECT count(*) FROM paid_orders"
CUSTOM = "learner-input\n"


def manifest_for(dialect: str = "postgresql") -> dict:
    return {
        "sql": {
            "dialects": {
                dialect: {
                    "publicSchema": "",
                    "columns": [{"name": "count", "type": "integer"}],
                    "limits": {
                        "queryMs": 1000,
                        "lockMs": 500,
                        "prepareMs": 2000,
                        "maxSourceBytes": 65536,
                        "maxResultRows": 100,
                        "maxResultBytes": 1048576,
                    },
                },
            },
        },
        "testcases": [
            {
                "id": "c1",
                "hidden": False,
                "input": {dialect: {"schema": "CREATE TABLE paid_orders(id INT)", "seed": "INSERT INTO paid_orders VALUES (1)"}},
                "expected": {dialect: {"columns": [{"name": "count", "type": "integer"}], "rows": [[1]]}},
            },
        ],
    }


def job_envelope(**overrides) -> dict:
    job = {
        "schemaVersion": "job-v1",
        "jobId": TASK_ID,
        "recordId": RECORD_ID,
        "domainId": "sandbox",
        "attemptId": f"{TASK_ID}-a1",
        "generation": 1,
        "leaseToken": LEASE,
        "sequence": 1,
        "mode": "sql_query",
        "pillar": "sql",
        "purpose": "submit",
        "runtimeId": "postgresql",
        "revisionId": RECORD_ID,
        "manifestDigest": "b" * 64,
    }
    job.update(overrides)
    return job


class FakeClient:
    """Minimal SpringWorkerClient double recording the protocol order."""

    def __init__(self, jobs, task_input, events, *, renew_error=None, fetch_error=None):
        self._jobs = list(jobs)
        self._input = task_input
        self.events = events
        self._renew_error = renew_error
        self._fetch_error = fetch_error
        self.reports = []

    def heartbeat(self, free_slots):
        self.events.append(("heartbeat", free_slots))
        return {"ok": True}

    def claim_job_v1(self):
        self.events.append("claim")
        return self._jobs.pop(0) if self._jobs else None

    def renew_lease(self, task_id, attempt, lease_hash, extend_seconds=30):
        self.events.append(("renew", task_id, attempt, lease_hash, extend_seconds))
        if self._renew_error:
            raise self._renew_error
        return {"leaseUntil": "2026-12-30T00:01:00Z"}

    def fetch_task_input(self, task_id, attempt, lease_hash, worker_id=None):
        self.events.append(("input", task_id, attempt, lease_hash))
        if self._fetch_error:
            raise self._fetch_error
        return self._input

    def report_result_v1(self, result):
        self.events.append(("result", result["verdict"]))
        self.reports.append(result)
        return {"outcome": "ACCEPTED", "idempotentReplay": False}


class PullWorkerLifecycleTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="codenavi-pull-test-"))
        self.addCleanup(lambda: __import__("shutil").rmtree(self.tmp, ignore_errors=True))
        self.content = self.tmp / "content"
        self.content.mkdir()
        self.raw = json.dumps(manifest_for(), sort_keys=True).encode("utf-8")
        self.digest = hashlib.sha256(self.raw).hexdigest()
        self.problem = self.content / "problems" / "sql" / "01-paid-orders"
        self.problem.mkdir(parents=True)
        (self.problem / "manifest.json").write_bytes(self.raw)
        self.health = self.tmp / "alive"
        self.slots = SlotConfig(self.tmp / "slots", {"postgresql": "", "mysql": ""})

    def _worker(self, client, execute, stop=None):
        cfg = PullWorkerConfig(content_root=self.content, poll_seconds=0, free_slots=2, health_file=self.health)
        return PullWorker(client, self.slots, cfg, execute=execute, stop_event=stop)

    def test_lifecycle_is_heartbeat_claim_renew_input_execute_result(self):
        events = []
        client = FakeClient([job_envelope(manifestDigest=self.digest)], {"sourceCode": SOURCE, "customInput": None, "manifestDigest": self.digest}, events)
        executed = []

        def execute(job):
            executed.append(job)
            return {"verdict": "AC", "reasonCode": "ACCEPTED", "passed": 1, "total": 1, "timingMs": {"total": 3.0}}

        worker = self._worker(client, execute)
        worker.run(max_iterations=1)

        self.assertEqual(worker.claims, 1)
        self.assertEqual(worker.executed, 1)
        ordered = [event[0] if isinstance(event, tuple) else event for event in events]
        self.assertEqual(ordered[:3], ["heartbeat", "claim", "renew"])
        self.assertEqual(ordered[3], "input")
        self.assertEqual(ordered[-1], "result")
        self.assertTrue(self.health.exists(), "the health marker proves the loop ran")
        # Learner source comes from /input, never from the envelope.
        self.assertEqual(executed[0]["source"], SOURCE)
        self.assertNotIn("sourceCode", job_envelope())

    def test_custom_input_is_refused_for_sql_without_executing(self):
        events = []
        client = FakeClient([job_envelope(purpose="run")], {"sourceCode": SOURCE, "customInput": CUSTOM}, events)
        executed = []
        worker = self._worker(client, lambda job: executed.append(job) or {"verdict": "AC"})
        worker.run(max_iterations=1)
        self.assertEqual(worker.executed, 0)
        self.assertEqual(client.reports[-1]["verdict"], "SE")
        self.assertEqual(client.reports[-1]["infraErrorCode"], "SQL_WORKER_UNAVAILABLE")
        self.assertNotIn("passed", client.reports[-1])

    def test_stale_lease_never_executes_or_reports(self):
        events = []
        client = FakeClient([job_envelope()], {"sourceCode": SOURCE, "customInput": None}, events, renew_error=SpringBridgeError("LEASE_EXPIRED", 409))
        executed = []
        worker = self._worker(client, lambda job: executed.append(job) or {"verdict": "AC"})
        worker.run(max_iterations=1)
        self.assertEqual(worker.dropped, 1)
        self.assertEqual(executed, [])
        self.assertEqual(client.reports, [])

    def test_lost_input_lease_never_executes(self):
        events = []
        client = FakeClient([job_envelope()], {"sourceCode": SOURCE, "customInput": None}, events, fetch_error=SpringBridgeError("STALE_LEASE", 409))
        executed = []
        worker = self._worker(client, lambda job: executed.append(job) or {"verdict": "AC"})
        worker.run(max_iterations=1)
        self.assertEqual(worker.dropped, 1)
        self.assertEqual(executed, [])

    def test_sigterm_drain_finishes_the_inflight_attempt_then_stops_claiming(self):
        stop = threading.Event()
        events = []
        client = FakeClient([job_envelope(manifestDigest=self.digest)], {"sourceCode": SOURCE, "customInput": None, "manifestDigest": self.digest}, events)
        executed = []

        def execute(job):
            executed.append(job)
            stop.set()  # SIGTERM arrives while the attempt is in flight
            return {"verdict": "AC", "reasonCode": "ACCEPTED", "timingMs": {"total": 1.0}}

        worker = self._worker(client, execute, stop=stop)
        worker.run()
        self.assertEqual(worker.executed, 1)
        self.assertEqual(len(client.reports), 1, "the in-flight attempt must still report")
        self.assertEqual(events.count("claim"), 1, "no new claim after the drain request")

    def test_missing_manifest_digest_reports_infra_se_without_executing(self):
        events = []
        client = FakeClient([job_envelope(manifestDigest="c" * 64)], {"sourceCode": SOURCE, "customInput": None, "manifestDigest": "c" * 64}, events)
        executed = []
        worker = self._worker(client, lambda job: executed.append(job) or {"verdict": "AC"})
        worker.run(max_iterations=1)
        self.assertEqual(executed, [])
        self.assertEqual(client.reports[-1]["verdict"], "SE")


class PullWorkerCompositionTest(unittest.TestCase):
    def test_find_manifest_is_digest_bound_and_fail_closed(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            raw = json.dumps(manifest_for(), sort_keys=True).encode("utf-8")
            digest = hashlib.sha256(raw).hexdigest()
            (root / "manifest.json").write_bytes(raw)
            self.assertEqual(find_manifest(root, digest)["sql"]["dialects"]["postgresql"]["columns"][0]["name"], "count")
            with self.assertRaises(ManifestLookupError):
                find_manifest(root, "d" * 64)
            with self.assertRaises(ConfigurationError):
                find_manifest(root, "not-a-digest")
            with self.assertRaises(ConfigurationError):
                find_manifest(root / "missing", digest)

    def test_execution_job_uses_task_input_source_and_public_cases_for_run(self):
        manifest = manifest_for()
        job = build_execution_job(job_envelope(purpose="run"), {"sourceCode": SOURCE, "customInput": None}, manifest)
        self.assertEqual(job["source"], SOURCE)
        self.assertEqual(job["purpose"], "run")
        self.assertEqual(job["identity"]["attemptId"], f"{TASK_ID}-a1")
        self.assertEqual(len(job["datasets"]), 1)
        hidden = {**manifest["testcases"][0], "hidden": True}
        hidden_manifest = {**manifest, "testcases": [hidden]}
        with self.assertRaises(ConfigurationError):
            build_execution_job(job_envelope(purpose="run"), {"sourceCode": SOURCE}, hidden_manifest)


class PullWorkerCliTest(unittest.TestCase):
    def test_run_pull_worker_rejects_missing_spring_url(self):
        with self.assertRaises(ConfigurationError):
            run_pull_worker("", "sql-worker", "sql_query:postgresql", 1, "tok")

    def test_run_pull_worker_reports_a_stopped_summary(self):
        stop = threading.Event()
        stop.set()
        with patch.dict("os.environ", {"CODENAVI_SQL_CONTENT_ROOT": tempfile.gettempdir()}, clear=False):
            code, summary = run_pull_worker(
                "http://127.0.0.1:1",
                "sql-worker",
                "sql_query:postgresql",
                1,
                "tok",
                poll_seconds=0,
                stop_event=stop,
            )
        self.assertEqual(code, 0)
        self.assertEqual(summary["status"], "stopped")
        self.assertEqual(summary["claims"], 0)


if __name__ == "__main__":
    unittest.main()
