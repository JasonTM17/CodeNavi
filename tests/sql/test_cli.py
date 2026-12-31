import io
import json
import os
import subprocess
import sys
import unittest
from contextlib import redirect_stdout
from unittest.mock import patch

import codenavi_sql.cli as cli

COMMIT = "a" * 40
OTHER_COMMIT = "b" * 40


def completed(stdout):
    return subprocess.CompletedProcess(["git"], 0, stdout=stdout, stderr="")


def invoke_cli(git_outputs, run_native):
    events = []

    def fake_git(args, **kwargs):
        events.append("rev-parse" if args[1] == "rev-parse" else "status")
        return completed(git_outputs.pop(0))

    def tracked_run_native(config, dialect):
        events.append("execute")
        return run_native(config, dialect)

    argv = [
        "codenavi_sql.cli",
        "integration",
        "--dialect",
        "postgresql",
        "--source-commit",
        COMMIT,
    ]
    stdout = io.StringIO()
    with patch.object(sys, "argv", argv), patch.object(cli.subprocess, "run", side_effect=fake_git), patch.object(
        cli, "run_native", side_effect=tracked_run_native
    ), patch.object(cli, "preflight", return_value={"available": True, "imageId": "sha256:" + "c" * 64}), redirect_stdout(stdout):
        with unittest.TestCase().assertRaises(SystemExit) as raised:
            cli.main()
    return raised.exception.code, json.loads(stdout.getvalue()), events


class CliPullWorkerTests(unittest.TestCase):
    def test_pull_worker_subcommand_passes_configuration_and_exits_with_its_code(self):
        calls = []

        def fake_run(spring_url, worker_id, capability, slots, token, poll_seconds, max_iterations):
            calls.append((spring_url, worker_id, capability, slots, token, poll_seconds, max_iterations))
            return 0, {"status": "stopped", "claims": 0, "executed": 0}

        argv = [
            "codenavi_sql.cli",
            "pull-worker",
            "--spring-url",
            "http://spring-server:8080",
            "--worker-id",
            "sql-worker-1",
            "--capability",
            "sql_query:postgresql",
            "--slots",
            "2",
            "--poll-seconds",
            "0.5",
            "--max-iterations",
            "3",
        ]
        stdout = io.StringIO()
        with patch.object(sys, "argv", argv), patch.dict(
            "os.environ", {"CODENAVI_WORKER_TOKEN": "worker-token-for-cli-test"}, clear=False
        ), patch.object(cli, "run_pull_worker", side_effect=fake_run), redirect_stdout(stdout):
            with unittest.TestCase().assertRaises(SystemExit) as raised:
                cli.main()

        self.assertEqual(raised.exception.code, 0)
        self.assertEqual(
            calls,
            [("http://spring-server:8080", "sql-worker-1", "sql_query:postgresql", 2, "worker-token-for-cli-test", 0.5, 3)],
        )
        self.assertEqual(json.loads(stdout.getvalue())["status"], "stopped")

    def test_pull_worker_capability_defaults_to_the_canonical_sql_query_key(self):
        # A03: `sql-judge-v1` was a stale non-canonical key that the Spring registry
        # never advertises, so the worker heartbeated a capability nobody could claim.
        calls = []

        def fake_run(spring_url, worker_id, capability, slots, token, poll_seconds, max_iterations):
            calls.append(capability)
            return 0, {"status": "stopped"}

        argv = ["codenavi_sql.cli", "pull-worker", "--worker-id", "sql-worker-1", "--max-iterations", "1"]
        stdout = io.StringIO()
        env = {"CODENAVI_WORKER_TOKEN": "worker-token-for-cli-test", "PATH": os.environ.get("PATH", "")}
        with patch.object(sys, "argv", argv), patch.dict("os.environ", env, clear=True), patch.object(
            cli, "run_pull_worker", side_effect=fake_run
        ), redirect_stdout(stdout):
            with unittest.TestCase().assertRaises(SystemExit) as raised:
                cli.main()

        self.assertEqual(raised.exception.code, 0)
        self.assertEqual(calls, ["sql_query:postgresql"])

    def test_pull_worker_rejects_non_canonical_capabilities_without_starting(self):
        for capability in ["sql-judge-v1", "stdin_stdout:cpp", "sql_query:sqlite", "sql_query:", "sql_query:postgresql,my"]:
            with self.subTest(capability=capability):
                calls = []
                argv = [
                    "codenavi_sql.cli", "pull-worker", "--worker-id", "sql-worker-1",
                    "--capability", capability, "--max-iterations", "1",
                ]
                stdout = io.StringIO()
                with patch.object(sys, "argv", argv), patch.dict(
                    "os.environ", {"CODENAVI_WORKER_TOKEN": "worker-token-for-cli-test"}, clear=False
                ), patch.object(cli, "run_pull_worker", side_effect=lambda *a: calls.append(a)), redirect_stdout(stdout):
                    with unittest.TestCase().assertRaises(SystemExit) as raised:
                        cli.main()
                self.assertEqual(raised.exception.code, 2)
                self.assertEqual(json.loads(stdout.getvalue())["reasonCode"], "INVALID_CAPABILITY")
                self.assertEqual(calls, [])


class CliSourceProvenanceTests(unittest.TestCase):
    def test_source_tree_is_checked_before_and_after_execution(self):
        code, output, events = invoke_cli(
            [COMMIT + "\n", "", COMMIT + "\n", ""],
            lambda config, dialect: {"status": "pass", "checks": []},
        )
        self.assertEqual(code, 0)
        self.assertEqual(events, ["rev-parse", "status", "execute", "rev-parse", "status"])
        self.assertEqual(output["sourceCommit"], COMMIT)
        self.assertEqual(output["sourceTreeVerified"], True)

    def test_dirty_source_tree_blocks_before_execution(self):
        code, output, events = invoke_cli(
            [COMMIT + "\n", " M workers/sql/src/codenavi_sql/execution/policy.py\n"],
            lambda config, dialect: {"status": "pass", "checks": []},
        )
        self.assertEqual(code, 2)
        self.assertEqual(output["reasonCode"], "SOURCE_TREE_DIRTY")
        self.assertEqual(events, ["rev-parse", "status"])

    def test_changed_source_tree_blocks_report_completion(self):
        code, output, events = invoke_cli(
            [COMMIT + "\n", "", OTHER_COMMIT + "\n", ""],
            lambda config, dialect: {"status": "pass", "checks": []},
        )
        self.assertEqual(code, 2)
        self.assertEqual(output["reasonCode"], "SOURCE_TREE_CHANGED")
        self.assertEqual(events, ["rev-parse", "status", "execute", "rev-parse", "status"])


if __name__ == "__main__":
    unittest.main()
