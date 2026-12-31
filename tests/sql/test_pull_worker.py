"""V3-P1-T04: pull-mode SQL worker lifecycle, lease-bound input and safe drain."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import tempfile
import threading
import time
import unittest
import urllib.error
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
        self.assertEqual(client.reports[-1]["domainId"], "sandbox")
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
    def test_spring_revision_includes_normalized_external_editorial(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            raw = b'{"sql":{}}'
            (root / "manifest.json").write_bytes(raw)
            (root / "editorial.md").write_bytes(b"one\r\ntwo\r")
            digest = hashlib.sha256(raw + b"\n--editorial.md--\none\ntwo\n").hexdigest()
            self.assertEqual(find_manifest(root, digest), {"sql": {}})
            (root / "editorial.md").write_bytes(b"changed")
            with self.assertRaises(ManifestLookupError):
                find_manifest(root, digest)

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


class ResilientClient(FakeClient):
    """Scripted Spring double for transient-failure, guard and retry paths."""

    def __init__(self, jobs, task_input, events, *, heartbeat_errors=(), claim_errors=(), report_errors=(),
                 guard_renew_errors=(), **kwargs):
        super().__init__(jobs, task_input, events, **kwargs)
        self._heartbeat_errors = list(heartbeat_errors)
        self._claim_errors = list(claim_errors)
        self._report_errors = list(report_errors)
        self._guard_renew_errors = list(guard_renew_errors)
        self.renew_calls = 0
        self.report_attempts = 0

    def heartbeat(self, free_slots):
        if self._heartbeat_errors:
            raise self._heartbeat_errors.pop(0)
        return super().heartbeat(free_slots)

    def claim_job_v1(self):
        if self._claim_errors:
            raise self._claim_errors.pop(0)
        return super().claim_job_v1()

    def renew_lease(self, task_id, attempt, lease_hash, extend_seconds=30):
        self.renew_calls += 1
        if self.renew_calls > 1 and self._guard_renew_errors:
            self.events.append(("renew-failed", task_id))
            raise self._guard_renew_errors.pop(0)
        return super().renew_lease(task_id, attempt, lease_hash, extend_seconds)

    def report_result_v1(self, result):
        self.report_attempts += 1
        if self._report_errors:
            raise self._report_errors.pop(0)
        return super().report_result_v1(result)


class PullWorkerReliabilityTest(unittest.TestCase):
    """A08: the daemon must survive transient Spring failures and hold its lease."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="codenavi-pull-reliability-"))
        self.addCleanup(lambda: __import__("shutil").rmtree(self.tmp, ignore_errors=True))
        self.content = self.tmp / "content"
        self.content.mkdir()
        self.raw = json.dumps(manifest_for(), sort_keys=True).encode("utf-8")
        self.digest = hashlib.sha256(self.raw).hexdigest()
        problem = self.content / "problems" / "sql" / "01-paid-orders"
        problem.mkdir(parents=True)
        (problem / "manifest.json").write_bytes(self.raw)
        self.health = self.tmp / "alive"
        self.slots = SlotConfig(self.tmp / "slots", {"postgresql": "", "mysql": ""})

    def _worker(self, client, execute, **overrides):
        cfg = PullWorkerConfig(
            content_root=self.content,
            poll_seconds=0,
            free_slots=2,
            health_file=self.health,
            **overrides,
        )
        worker = PullWorker(client, self.slots, cfg, execute=execute)
        worker._jitter = lambda: 0.0
        return worker

    def test_transient_heartbeat_and_claim_failures_are_retried_with_backoff(self):
        events = []
        client = ResilientClient(
            [job_envelope(manifestDigest=self.digest)],
            {"sourceCode": SOURCE, "customInput": None, "manifestDigest": self.digest},
            events,
            heartbeat_errors=[SpringBridgeError("WORKER_CAPACITY_EXCEEDED", 429)],
            claim_errors=[SpringBridgeError("SQL_WORKER_UNAVAILABLE", 503), urllib.error.URLError("reset")],
        )
        executed = []
        worker = self._worker(client, lambda job: executed.append(job) or {"verdict": "AC", "reasonCode": "ACCEPTED", "timingMs": {"total": 1.0}})
        self.assertEqual(worker.run(max_iterations=1), 0)
        self.assertEqual(worker.claims, 1, "the claim must survive the transient failures")
        self.assertEqual(worker.executed, 1)
        self.assertEqual(worker.transient_failures, 3)
        self.assertEqual(worker.retry_sleeps, 3, "each transient failure backs off once")
        self.assertEqual(len(client.reports), 1)
        self.assertIsNone(worker.fatal_reason)

    def test_non_retryable_auth_failure_exits_with_a_reason_code(self):
        events = []
        client = ResilientClient([], None, events, heartbeat_errors=[SpringBridgeError("WORKER_AUTH_FAILED", 401)])
        worker = self._worker(client, lambda job: {"verdict": "AC"})
        self.assertEqual(worker.run(), 1)
        self.assertEqual(worker.fatal_reason, "WORKER_AUTH_FAILED")
        self.assertEqual(worker.retry_sleeps, 0, "an auth refusal is never retried")

    def test_result_delivery_is_retried_after_transient_failures(self):
        events = []
        client = ResilientClient(
            [job_envelope(manifestDigest=self.digest)],
            {"sourceCode": SOURCE, "customInput": None, "manifestDigest": self.digest},
            events,
            report_errors=[SpringBridgeError("SQL_WORKER_UNAVAILABLE", 503), SpringBridgeError("SQL_WORKER_UNAVAILABLE", 503)],
        )
        worker = self._worker(client, lambda job: {"verdict": "AC", "reasonCode": "ACCEPTED", "timingMs": {"total": 1.0}})
        self.assertEqual(worker.run(max_iterations=1), 0)
        self.assertEqual(client.report_attempts, 3, "two transient failures then one accepted delivery")
        self.assertEqual(len(client.reports), 1)
        self.assertEqual(worker.dropped, 0)

    def test_background_guard_heartbeats_zero_free_slots_and_renews_the_lease(self):
        events = []
        client = ResilientClient(
            [job_envelope(manifestDigest=self.digest)],
            {"sourceCode": SOURCE, "customInput": None, "manifestDigest": self.digest},
            events,
        )

        def execute(_job):
            time.sleep(2.2)  # two guard ticks at a one-second lease
            return {"verdict": "AC", "reasonCode": "ACCEPTED", "timingMs": {"total": 2.2}}

        worker = self._worker(client, execute, lease_seconds=1)
        worker.run(max_iterations=1)
        busy_heartbeats = [event for event in events if isinstance(event, tuple) and event[0] == "heartbeat" and event[1] == 0]
        self.assertGreaterEqual(len(busy_heartbeats), 2, "the busy heartbeat must announce zero free slots")
        self.assertGreaterEqual(client.renew_calls, 2, "the lease must be renewed while the query runs")
        self.assertEqual(worker.executed, 1)

    def test_lost_lease_cancels_the_in_flight_query_through_the_event(self):
        events = []
        client = ResilientClient(
            [job_envelope(manifestDigest=self.digest)],
            {"sourceCode": SOURCE, "customInput": None, "manifestDigest": self.digest},
            events,
            guard_renew_errors=[SpringBridgeError("LEASE_EXPIRED", 409)],
        )
        captured = {}

        def execute(_job):
            cancel = captured["cancel"]
            for _ in range(60):
                if cancel.is_set():
                    return {"verdict": "SE", "reasonCode": "CANCELED", "timingMs": {"total": 1.0}}
                time.sleep(0.1)
            return {"verdict": "AC", "reasonCode": "ACCEPTED", "timingMs": {"total": 6.0}}

        worker = self._worker(client, execute, lease_seconds=1)
        original = worker._compute

        def spy(**kwargs):
            captured["cancel"] = kwargs["cancel"]
            return original(**kwargs)

        worker._compute = spy
        worker.run(max_iterations=1)
        self.assertEqual(worker.executed, 1)
        self.assertTrue(captured["cancel"].is_set(), "a lost lease must cancel the running query")
        self.assertEqual([r["verdict"] for r in client.reports], ["SE"])

    def test_boot_runs_janitor_and_parser_warmup_before_the_first_claim(self):
        events = []
        client = FakeClient([], None, events)
        worker = self._worker(client, lambda job: {"verdict": "AC"})
        order = []
        with patch("codenavi_sql.transport.pull_worker.reap_expired", side_effect=lambda _cfg: order.append("reap") or {"removed": 2, "quarantined": 0}), \
             patch("codenavi_sql.transport.pull_worker.warm_parser", side_effect=lambda: order.append("warm")):
            worker.run(max_iterations=0)
        self.assertEqual(order, ["reap", "warm"])
        self.assertEqual(worker.reaped, {"removed": 2, "quarantined": 0})
        self.assertEqual(events, [], "boot hygiene happens before any Spring call")

    def test_manifest_lookup_is_memoized_per_digest(self):
        events = []
        jobs = [job_envelope(manifestDigest=self.digest), job_envelope(manifestDigest=self.digest)]
        client = FakeClient(jobs, {"sourceCode": SOURCE, "customInput": None, "manifestDigest": self.digest}, events)
        worker = self._worker(client, lambda job: {"verdict": "AC", "reasonCode": "ACCEPTED", "timingMs": {"total": 1.0}})
        worker.run(max_iterations=2)
        self.assertEqual(worker.executed, 2)
        self.assertEqual(worker._manifests.misses, 1, "the second attempt reuses the cached manifest")
        self.assertEqual(worker._manifests.hits, 1)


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
