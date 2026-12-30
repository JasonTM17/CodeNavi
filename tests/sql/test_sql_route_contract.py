"""Phase 4 (B09 & B10): SQL route ownership, strict protocol-v1 contract, and HTTP status handling."""
from __future__ import annotations

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import threading
import unittest

from codenavi_sql.contracts.errors import ConfigurationError, JudgeError
from codenavi_sql.execution.executor import parse_job
from codenavi_sql.transport.pull_worker import build_execution_job
from codenavi_sql.transport.spring_bridge import (
    SpringBridgeError,
    SpringWorkerClient,
    SpringWorkerConfig,
    map_sql_result_to_result_v1,
    validate_result_v1,
)
from test_pull_worker import job_envelope


REPO_ROOT = Path(__file__).resolve().parents[2]
PAID_ORDERS_MANIFEST = REPO_ROOT / "content" / "problems" / "sql" / "01-paid-orders" / "manifest.json"


class SqlRouteContractTest(unittest.TestCase):
    def _start_raw_server(self, responder):
        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                return

            def do_POST(self):  # noqa: N802
                length = int(self.headers.get("Content-Length", "0"))
                _ = self.rfile.read(length) if length else b""
                status, raw_bytes = responder(self.path)
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw_bytes)))
                self.end_headers()
                if raw_bytes:
                    self.wfile.write(raw_bytes)

        srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        port = srv.server_address[1]
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        self.addCleanup(srv.server_close)
        self.addCleanup(srv.shutdown)
        return f"http://127.0.0.1:{port}"

    def test_pull_worker_four_positive_contracts_against_real_manifest(self):
        manifest = json.loads(PAID_ORDERS_MANIFEST.read_text(encoding="utf-8"))
        total_cases = len(manifest["testcases"])
        public_cases = sum(1 for tc in manifest["testcases"] if not tc.get("hidden"))
        self.assertGreater(total_cases, public_cases)
        self.assertGreater(public_cases, 0)

        for dialect in ("postgresql", "mysql"):
            ref_sql = manifest["referenceSolutions"][dialect]
            for purpose in ("run", "submit"):
                with self.subTest(dialect=dialect, purpose=purpose):
                    env = job_envelope(runtimeId=dialect, purpose=purpose)
                    built = build_execution_job(env, {"sourceCode": ref_sql}, manifest)
                    parsed_job, spec, datasets = parse_job(built)
                    self.assertEqual(parsed_job["purpose"], purpose)
                    self.assertEqual(spec.dialect, dialect)
                    expected_len = public_cases if purpose == "run" else total_cases
                    self.assertEqual(len(datasets), expected_len)
                    if purpose == "run":
                        self.assertTrue(all(d["visibility"] == "public" for d in datasets))

    def test_negative_contracts_rejected_without_relaxing_parser(self):
        manifest = json.loads(PAID_ORDERS_MANIFEST.read_text(encoding="utf-8"))
        valid = build_execution_job(
            job_envelope(runtimeId="postgresql", purpose="submit"),
            {"sourceCode": manifest["referenceSolutions"]["postgresql"]},
            manifest,
        )

        # Retired direct Go payload shape MUST be rejected
        legacy_go_payload = {
            "taskId": "demo",
            "attempt": 1,
            "generation": 1,
            "dialect": "postgresql",
            "purpose": "run",
            "source": "SELECT 1",
            "revisionId": "rev-1",
        }
        with self.assertRaises(JudgeError) as ctx:
            parse_job(legacy_go_payload)
        self.assertEqual(ctx.exception.code, "INVALID_CONTRACT")

        # Tampered digest MUST be rejected
        bad_digest = dict(valid, testPackageDigest="0" * 64)
        with self.assertRaises(JudgeError):
            parse_job(bad_digest)

        # Missing datasets MUST be rejected
        no_datasets = dict(valid, datasets=[])
        with self.assertRaises(JudgeError):
            parse_job(no_datasets)

        # Mismatched dialect in spec MUST be rejected
        bad_spec = dict(valid["spec"], dialect="sqlite")
        with self.assertRaises(JudgeError):
            parse_job(dict(valid, spec=bad_spec))

        # Missing identity field MUST be rejected
        bad_identity = dict(valid["identity"])
        bad_identity.pop("leaseToken", None)
        with self.assertRaises(JudgeError):
            parse_job(dict(valid, identity=bad_identity))

    def test_http_status_classification_and_malformed_200_rejection(self):
        scenarios = [
            ("429_retryable", 429, b'{"error":"WORKER_CAPACITY_EXCEEDED"}', SpringBridgeError, "WORKER_CAPACITY_EXCEEDED", True),
            ("503_retryable", 503, b'{"error":{"code":"SQL_WORKER_UNAVAILABLE"}}', SpringBridgeError, "SQL_WORKER_UNAVAILABLE", True),
            ("400_fatal", 400, b'{"error":{"code":"BAD_REQUEST"}}', SpringBridgeError, "BAD_REQUEST", False),
            ("401_fatal", 401, b'{"error":{"code":"WORKER_AUTH_FAILED"}}', SpringBridgeError, "WORKER_AUTH_FAILED", False),
            ("409_conflict", 409, b'{"error":{"code":"STALE_REJECTED"}}', SpringBridgeError, "STALE_REJECTED", False),
            ("200_empty", 200, b"", ConfigurationError, "ERR_INVALID_FIELD", None),
            ("200_corrupt_json", 200, b"{not-json", ConfigurationError, "ERR_INVALID_FIELD", None),
        ]

        valid_res = map_sql_result_to_result_v1(
            job_envelope(),
            {"verdict": "AC", "reasonCode": "ACCEPTED", "timingMs": {"total": 2.0}},
        )

        for name, status, raw_body, exc_cls, want_code, want_retryable in scenarios:
            with self.subTest(case=name):
                base_url = self._start_raw_server(lambda _p, s=status, b=raw_body: (s, b))
                client = SpringWorkerClient(
                    SpringWorkerConfig(
                        base_url=base_url,
                        token="tok-sql-b10",
                        worker_id="sql-b10-w1",
                        capability_key="sql_query:postgresql",
                        executor_version="sql-v1",
                        runtime_digest="sha256:pg17",
                    )
                )
                with self.assertRaises(exc_cls) as err:
                    client.report_result_v1(valid_res)
                self.assertEqual(err.exception.code, want_code)
                if want_retryable is not None:
                    self.assertEqual(err.exception.retryable, want_retryable)

        # Empty or invalid verdict is rejected fail-closed before transport
        for bad_verdict in ("", "UNKNOWN", None):
            with self.assertRaises(ConfigurationError):
                validate_result_v1({**valid_res, "verdict": bad_verdict})


if __name__ == "__main__":
    unittest.main()
