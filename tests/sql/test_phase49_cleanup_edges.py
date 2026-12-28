"""Phase 49 edge-case tests: post-query-pre-compare cancel & failed docker rm quarantine."""
from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess
import tempfile
import threading
import types
import unittest
from unittest.mock import patch

from codenavi_sql.certification.integration import job as make_job
from codenavi_sql.contracts.codec import Table
from codenavi_sql.contracts.errors import JudgeError
from codenavi_sql.execution import executor
from codenavi_sql.execution.slots import Slot, SlotConfig


class _FakeSlot:
    def __init__(self, *_args, **_kwargs) -> None:
        self.id = "0" * 32

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return None


class Phase49CleanupEdgeTests(unittest.TestCase):
    def test_cancel_after_query_before_compare_returns_canceled_and_skips_compare(self) -> None:
        columns = [{"name": "label", "type": "text", "nullable": True}]
        spec = {
            "dialect": "postgresql",
            "tables": ["items"],
            "columns": columns,
            "comparison": {"mode": "bag"},
            "limits": {"query_ms": 2000},
        }
        datasets = [{
            "id": "d1",
            "visibility": "public",
            "schema": ["CREATE TABLE items (id INT PRIMARY KEY, label VARCHAR(32))"],
            "seed": ["INSERT INTO items (id, label) VALUES (1, 'one')"],
            "expected": {"columns": columns, "rows": [[{"type": "text", "value": "one"}]]},
        }]
        sample_job = make_job(spec, "SELECT label FROM items", datasets)

        cancel = threading.Event()
        compare_called = False

        fake_driver = types.SimpleNamespace(
            provision=lambda *_a, **_kw: {"dialect": "postgresql", "engineVersion": "17.12"},
            execute=lambda *_a, **_kw: (
                cancel.set(),
                object(),
            )[1],
        )

        def fail_if_compared(*_a, **_kw):
            nonlocal compare_called
            compare_called = True
            raise AssertionError("compare() must not run when canceled post-query")

        cfg = SlotConfig(
            root=Path(tempfile.gettempdir()) / "cn-p49-cancel-test",
            images={"postgresql": "postgres:17@" + "sha256:" + "a" * 64},
        )
        with (
            patch.object(executor, "Slot", _FakeSlot),
            patch.object(executor.importlib, "import_module", return_value=fake_driver),
            patch.object(executor, "compare", side_effect=fail_if_compared),
        ):
            res = executor.execute_job(sample_job, cfg, cancel=cancel)

        self.assertEqual(res["lifecycle"], "canceled")
        self.assertEqual(res["verdict"], "SE")
        self.assertEqual(res["reasonCode"], "CANCELED")
        self.assertEqual(res["completedDatasets"], 0)
        self.assertFalse(compare_called)

    def test_failed_docker_rm_quarantines_slot_instead_of_deleting_manifest(self) -> None:
        with tempfile.TemporaryDirectory(prefix="cn-p49-quarantine-") as tmp:
            root = Path(tmp)
            cfg = SlotConfig(root=root, images={"postgresql": "postgres:17@" + "sha256:" + "a" * 64})
            slot = Slot(cfg, "postgresql", "att-1")
            slot.path.mkdir(mode=0o700)
            slot.container_id = "b" * 64
            slot.manifest = {
                "version": 1,
                "slotId": slot.id,
                "attemptId": "att-1",
                "dialect": "postgresql",
                "image": cfg.images["postgresql"],
                "expiresAt": 9999999999,
                "containerId": slot.container_id,
                "state": "starting",
            }
            slot._write_manifest()

            def fake_run(cmd, **_kw):
                if "rm" in cmd:
                    return subprocess.CompletedProcess(cmd, 1, stdout="", stderr="daemon error")
                if "ps" in cmd:
                    return subprocess.CompletedProcess(cmd, 0, stdout=slot.container_id + "\n", stderr="")
                raise AssertionError(f"unexpected docker command: {cmd}")

            with patch("codenavi_sql.execution.slots.subprocess.run", side_effect=fake_run):
                with self.assertRaises(JudgeError) as ctx:
                    slot.cleanup()
            self.assertEqual(ctx.exception.code, "SLOT_CLEANUP_FAILED")
            self.assertTrue((slot.path / "manifest.json").exists())
            saved = json.loads((slot.path / "manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(saved["state"], "quarantined")
            self.assertEqual(os.path.basename(slot.path), slot.id)


if __name__ == "__main__":
    unittest.main()
