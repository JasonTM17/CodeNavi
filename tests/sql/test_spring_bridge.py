"""Unit tests for the Python SQL worker job-v1 <-> Spring HTTP bridge."""
from __future__ import annotations

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import threading
import unittest

from codenavi_sql.contracts.errors import ConfigurationError
from codenavi_sql.transport.spring_bridge import (
    TOKEN_HEADER,
    SpringBridgeError,
    SpringWorkerClient,
    SpringWorkerConfig,
    map_sql_result_to_result_v1,
    validate_result_v1,
    validate_sql_job_v1,
)

TASK_ID = "01950000-0000-7000-8000-000000000301"
RECORD_ID = "01950000-0000-7000-8000-000000000302"
REV_ID = "01950000-0000-7000-8000-000000000303"
LEASE_TOKEN = "a" * 64


def valid_job(**overrides):
    job = {
        "schemaVersion": "job-v1",
        "jobId": TASK_ID,
        "recordId": RECORD_ID,
        "domainId": "system",
        "attemptId": f"{TASK_ID}-a1",
        "generation": 1,
        "leaseToken": LEASE_TOKEN,
        "sequence": 1,
        "mode": "sql_query",
        "pillar": "sql",
        "purpose": "submit",
        "runtimeId": "postgresql",
        "revisionId": REV_ID,
        "priority": 5,
        "deadlineAt": "2026-12-29T05:00:00.000Z",
    }
    job.update(overrides)
    return job


class SpringBridgeTest(unittest.TestCase):
    def _start_server(self, handler_fn):
        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                return

            def do_POST(self):  # noqa: N802
                length = int(self.headers.get("Content-Length", "0"))
                raw = self.rfile.read(length) if length else b""
                status, body = handler_fn(self.path, self.headers, raw)
                self.send_response(status)
                if body is not None:
                    data = json.dumps(body).encode("utf-8")
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                else:
                    self.end_headers()

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return f"http://127.0.0.1:{port}"

    def _client(self, base_url: str, token: str = "tok-sql-v1") -> SpringWorkerClient:
        return SpringWorkerClient(
            SpringWorkerConfig(
                base_url=base_url,
                token=token,
                worker_id="sql-w1",
                capability_key="sql_query:postgresql",
                executor_version="sql-v1",
                runtime_digest="sha256:pg17",
            )
        )

    def test_validate_sql_job_v1_rejects_bad_envelopes(self):
        valid_limits = {
            "cpuQuotaMs": 2000,
            "wallMs": 5000,
            "memoryLimitBytes": 256 * 1024 * 1024,
            "pidsLimit": 64,
            "fsizeBytes": 16 * 1024 * 1024,
            "nofile": 128,
            "network": "none",
            "readonlyRootfs": True,
        }
        self.assertEqual(validate_sql_job_v1(valid_job(limits=valid_limits))["runtimeId"], "postgresql")
        for bad in (
            valid_job(schemaVersion="job-v2"),
            valid_job(mode="stdin_stdout", pillar="algorithm", runtimeId="cpp"),
            valid_job(runtimeId="cpp"),
            valid_job(generation="1"),
            valid_job(generation=0),
            valid_job(leaseToken="short"),
            valid_job(extra=True),
            valid_job(priority=-20),
            valid_job(limits={**valid_limits, "network": "bridge"}),
            valid_job(limits={**valid_limits, "cpuQuotaMs": 0}),
            valid_job(limits={**valid_limits, "readonlyRootfs": "true"}),
            valid_job(limits={**valid_limits, "extra": 1}),
            valid_job(limits="bad"),
        ):
            with self.assertRaises(ConfigurationError):
                validate_sql_job_v1(bad)

    def test_validate_result_v1_enforces_domain_id_length(self):
        base = map_sql_result_to_result_v1(valid_job(), {"verdict": "AC", "reasonCode": "ACCEPTED", "timingMs": {"total": 1.0}})
        self.assertEqual(validate_result_v1({**base, "domainId": "a" * 160})["domainId"], "a" * 160)
        for bad_domain in ("", "a" * 161):
            with self.assertRaises(ConfigurationError):
                validate_result_v1({**base, "domainId": bad_domain})

    def test_map_sql_result_preserves_null_infra_and_blocks_learner_blame(self):
        job = valid_job()
        ac = map_sql_result_to_result_v1(
            job,
            {"verdict": "AC", "reasonCode": "ACCEPTED", "passed": 5, "total": 5, "timingMs": {"query": 12.3, "cleanup": 4.1, "total": 10.0}},
        )
        self.assertIn("infraErrorCode", ac)
        self.assertIsNone(ac["infraErrorCode"])
        self.assertEqual(ac["sequence"], 2)
        self.assertEqual(ac["phaseTimingsMs"]["total"], 12.3)

        se_infra = map_sql_result_to_result_v1(
            job,
            {"verdict": "SE", "reasonCode": "CONTAINER_CONTROL_ERROR", "timingMs": {"total": 1.0}},
        )
        self.assertEqual(se_infra["infraErrorCode"], "SQL_WORKER_UNAVAILABLE")

        se_timeout = map_sql_result_to_result_v1(
            job,
            {"verdict": "TLE", "reasonCode": "SQL_QUERY_TIMEOUT", "timingMs": {"query": 2000, "total": 2000}},
        )
        self.assertIsNone(se_timeout["infraErrorCode"])

        bad = dict(ac, verdict="WA", infraErrorCode="SQL_WORKER_UNAVAILABLE")
        with self.assertRaises(ConfigurationError) as ctx:
            validate_result_v1(bad)
        self.assertEqual(ctx.exception.code, "ERR_INFRA_VERDICT_CONFLICT")

    def test_http_heartbeat_claim_report_replay_conflict_and_secret_safe_failure(self):
        seen: list[tuple[str, str, dict]] = []
        state = {"claim_calls": 0, "result_calls": 0}

        def handler(path, headers, raw):
            tok = headers.get(TOKEN_HEADER, "")
            if tok != "tok-sql-v1":
                return 401, {"error": {"code": "WORKER_AUTH_FAILED"}}
            body = json.loads(raw.decode("utf-8")) if raw else {}
            seen.append((path, tok, body))
            if path == "/internal/judging/heartbeat":
                return 200, {"ok": True, "freeSlots": body["freeSlots"], "totalSlots": body["totalSlots"]}
            if path == "/internal/judging/v1/claim":
                state["claim_calls"] += 1
                if state["claim_calls"] == 1:
                    return 204, None
                if state["claim_calls"] == 4:
                    return 200, valid_job(schemaVersion="job-v2")
                return 200, valid_job()
            if path == "/internal/judging/v1/result":
                self.assertIn("infraErrorCode", body)
                state["result_calls"] += 1
                if body["verdict"] == "WA":
                    return 409, {"error": {"code": "RESULT_CONFLICT"}}
                return 200, {"outcome": "ACCEPTED", "idempotentReplay": state["result_calls"] > 1}
            return 404, {"error": {"code": "NOT_FOUND"}}

        base_url = self._start_server(handler)
        client = self._client(base_url)

        self.assertTrue(client.heartbeat(1)["ok"])
        self.assertIsNone(client.run_once(lambda _j: {"verdict": "AC"}))

        res = client.run_once(lambda _j: {"verdict": "AC", "reasonCode": "ACCEPTED", "passed": 3, "total": 3, "timingMs": {"query": 5, "total": 5}})
        self.assertEqual(res, {"outcome": "ACCEPTED", "idempotentReplay": False})

        # Executor failure maps safely to SE/SQL_WORKER_UNAVAILABLE with zero secret leakage.
        res_err = client.run_once(lambda _j: (_ for _ in ()).throw(RuntimeError("SECRET_DB_PASSWORD_LEAK")))
        self.assertEqual(res_err, {"outcome": "ACCEPTED", "idempotentReplay": True})
        err_payload = [b for p, _, b in seen if p == "/internal/judging/v1/result"][-1]
        self.assertEqual(err_payload["verdict"], "SE")
        self.assertEqual(err_payload["infraErrorCode"], "SQL_WORKER_UNAVAILABLE")
        self.assertNotIn("SECRET_DB_PASSWORD_LEAK", json.dumps(err_payload))

        with self.assertRaises(ConfigurationError) as bad_ver:
            client.claim_job_v1()
        self.assertEqual(bad_ver.exception.code, "ERR_UNSUPPORTED_VERSION")

        wa_res = map_sql_result_to_result_v1(valid_job(), {"verdict": "WA", "reasonCode": "ROW_COUNT_MISMATCH", "timingMs": {"total": 2}})
        with self.assertRaises(SpringBridgeError) as conflict:
            client.report_result_v1(wa_res)
        self.assertEqual(conflict.exception.code, "RESULT_CONFLICT")
        self.assertEqual(conflict.exception.http_status, 409)

        with self.assertRaises(SpringBridgeError) as unauth:
            self._client(base_url, token="wrong").heartbeat(1)
        self.assertEqual(unauth.exception.code, "WORKER_AUTH_FAILED")
        self.assertEqual(unauth.exception.http_status, 401)

    def test_problem_id_lifecycle_compare_timing_and_renew_lease_parity(self):
        job_with_pid = valid_job(problemId=42)
        self.assertEqual(validate_sql_job_v1(job_with_pid)["problemId"], 42)
        for bad_pid in (0, -1, "42", True):
            with self.assertRaises(ConfigurationError):
                validate_sql_job_v1(valid_job(problemId=bad_pid))

        canceled = map_sql_result_to_result_v1(
            job_with_pid,
            {
                "verdict": "SE",
                "lifecycle": "canceled",
                "reasonCode": "CANCELED",
                "timingMs": {"query": 5.0, "compare": 1.25, "cleanup": 2.0, "total": 8.25},
            },
        )
        self.assertEqual(canceled["lifecycle"], "canceled")
        self.assertIsNone(canceled["infraErrorCode"])
        self.assertEqual(canceled["phaseTimingsMs"]["check"], 1.25)

        seccomp_err = map_sql_result_to_result_v1(
            job_with_pid,
            {"verdict": "SE", "reasonCode": "SECCOMP_REQUIRED", "timingMs": {"total": 1.0}},
        )
        self.assertEqual(seccomp_err["infraErrorCode"], "CAPABILITY_UNAVAILABLE")

        with self.assertRaises(ConfigurationError):
            validate_result_v1({**canceled, "lifecycle": "cancelled"})

        def handler(path, headers, raw):
            if headers.get(TOKEN_HEADER) != "tok-sql-v1":
                return 401, {"error": {"code": "WORKER_AUTH_FAILED"}}
            body = json.loads(raw.decode("utf-8"))
            if path == "/internal/judging/renew":
                if body["attempt"] == 2:
                    return 409, {"error": {"code": "LEASE_EXPIRED"}}
                return 200, {"leaseUntil": "2026-12-29T05:01:00.000Z"}
            return 404, {"error": {"code": "NOT_FOUND"}}

        base_url = self._start_server(handler)
        client = self._client(base_url)
        renewed = client.renew_lease(TASK_ID, 1, LEASE_TOKEN, 60)
        self.assertEqual(renewed["leaseUntil"], "2026-12-29T05:01:00.000Z")
        with self.assertRaises(SpringBridgeError) as expired:
            client.renew_lease(TASK_ID, 2, LEASE_TOKEN, 60)
        self.assertEqual(expired.exception.code, "LEASE_EXPIRED")
        self.assertEqual(expired.exception.http_status, 409)

    def test_fetch_task_input_is_lease_bound_bounded_and_fail_closed(self):
        def handler(path, headers, raw):
            if headers.get(TOKEN_HEADER) != "tok-sql-v1":
                return 401, {"error": {"code": "WORKER_AUTH_FAILED"}}
            body = json.loads(raw.decode("utf-8"))
            expected = f"/internal/judging/v1/tasks/{TASK_ID}/input"
            if path != expected:
                return 404, {"error": {"code": "TASK_NOT_FOUND"}}
            if body["workerId"] != "sql-w1" or body["attempt"] != 1 or body["leaseHash"] != LEASE_TOKEN:
                return 409, {"error": {"code": "STALE_LEASE"}}
            return 200, {
                "sourceCode": "SELECT 1",
                "customInput": None,
                "manifestDigest": "b" * 64,
            }

        base_url = self._start_server(handler)
        client = self._client(base_url)

        ok = client.fetch_task_input(TASK_ID, 1, LEASE_TOKEN)
        self.assertEqual(ok["sourceCode"], "SELECT 1")
        self.assertIsNone(ok["customInput"])
        self.assertEqual(ok["manifestDigest"], "b" * 64)

        with self.assertRaises(SpringBridgeError) as stale:
            client.fetch_task_input(TASK_ID, 1, "b" * 64)
        self.assertEqual(stale.exception.code, "STALE_LEASE")
        self.assertEqual(stale.exception.http_status, 409)

        with self.assertRaises(SpringBridgeError) as missing:
            client.fetch_task_input("01950000-0000-7000-8000-0000000000ff", 1, LEASE_TOKEN)
        self.assertEqual(missing.exception.code, "TASK_NOT_FOUND")

        with self.assertRaises(SpringBridgeError) as unauth:
            self._client(base_url, token="wrong").fetch_task_input(TASK_ID, 1, LEASE_TOKEN)
        self.assertEqual(unauth.exception.code, "WORKER_AUTH_FAILED")

        for bad in (
            lambda: client.fetch_task_input(TASK_ID, 0, LEASE_TOKEN),
            lambda: client.fetch_task_input(TASK_ID, 1, "short"),
            lambda: client.fetch_task_input("not-a-uuid", 1, LEASE_TOKEN),
        ):
            with self.assertRaises(ConfigurationError):
                bad()

    def test_se_reasons_map_onto_springs_allowed_infra_error_codes(self):
        """A25: every SQL SE reason must resolve to a code Spring accepts."""
        spring_allowed = {
            "SANDBOX_TIMEOUT",
            "CLEANUP_FAILED",
            "IMAGE_MISSING",
            "GOJUDGE_UNAVAILABLE",
            "SQL_WORKER_UNAVAILABLE",
            "CAPABILITY_UNAVAILABLE",
        }
        reason_to_spring = {
            "SANDBOX_UNAVAILABLE": "SQL_WORKER_UNAVAILABLE",
            "SUBMISSION_DEADLINE_EXCEEDED": "SANDBOX_TIMEOUT",
            "FIXTURE_PREPARATION_TIMEOUT": "SANDBOX_TIMEOUT",
            "FIXTURE_PREPARATION_FAILED": "SQL_WORKER_UNAVAILABLE",
            "SQL_DISK_SPACE_EXHAUSTED": "SQL_WORKER_UNAVAILABLE",
            "SQL_FILE_DESCRIPTOR_LIMIT": "SQL_WORKER_UNAVAILABLE",
            "INTERNAL_ERROR": "SQL_WORKER_UNAVAILABLE",
            "ORACLE_VALIDATION_FAILED": "SQL_WORKER_UNAVAILABLE",
            "INVALID_SLOT_DATABASE": "SQL_WORKER_UNAVAILABLE",
            "SLOT_CLEANUP_FAILED": "CLEANUP_FAILED",
            "SLOT_TERMINATION_FAILED": "CLEANUP_FAILED",
        }
        job = valid_job()
        for reason, expected in reason_to_spring.items():
            result = map_sql_result_to_result_v1(job, {"verdict": "SE", "reasonCode": reason, "timingMs": {"total": 1.0}})
            self.assertEqual(result["infraErrorCode"], expected, reason)
            self.assertIn(result["infraErrorCode"], spring_allowed, reason)

    def test_client_refuses_redirects_without_replaying_the_token(self):
        """A25: a 30x must never forward the worker token to another origin."""
        hits: list[str] = []

        def handler(path, headers, raw):
            if path == "/internal/judging/heartbeat":
                return 302, {"error": {"code": "REDIRECT_REFUSED"}}
            return 200, {"secretSink": True}

        class RedirectHandler(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                return

            def do_POST(self):  # noqa: N802
                length = int(self.headers.get("Content-Length", "0"))
                if length:
                    self.rfile.read(length)
                hits.append(self.path)
                status, body = handler(self.path, self.headers, b"")
                payload = json.dumps(body).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Location", "/internal/judging/elsewhere")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

        server = ThreadingHTTPServer(("127.0.0.1", 0), RedirectHandler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        client = self._client(f"http://127.0.0.1:{server.server_address[1]}")
        with self.assertRaises(SpringBridgeError) as refused:
            client.heartbeat(1)
        self.assertEqual(refused.exception.http_status, 302)
        self.assertFalse(refused.exception.retryable, "a redirect must not be retried blindly")
        self.assertEqual(hits, ["/internal/judging/heartbeat"], "the redirect target must never be contacted")

    def test_fetch_task_input_rejects_oversized_or_malformed_payloads(self):
        cases = {
            "customInput": {"sourceCode": "SELECT 1", "customInput": "x" * 65537},
            "manifestDigest": {"sourceCode": "SELECT 1", "manifestDigest": "sha256:" + "b" * 64},
            "sourceCode": {"sourceCode": "x" * (262144 + 1)},
            "notAnObject": ["sourceCode"],
        }
        for name, payload in cases.items():
            def handler(_path, _headers, _raw, body=payload):
                return 200, body

            base_url = self._start_server(handler)
            client = self._client(base_url)
            with self.assertRaises(ConfigurationError, msg=name):
                client.fetch_task_input(TASK_ID, 1, LEASE_TOKEN)


if __name__ == "__main__":
    unittest.main()
