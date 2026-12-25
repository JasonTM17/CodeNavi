import io
import json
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
