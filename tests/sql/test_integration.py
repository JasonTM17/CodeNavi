import json
import os
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import codenavi_sql.certification.integration as integration
from codenavi_sql.execution.slots import SlotConfig


class CatalogParallelTests(unittest.TestCase):
    def test_catalog_parallelism_is_bounded_ordered_and_reported(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            expected_names = []
            for index in range(1, 21):
                name = f"{index:02d}-problem"
                expected_names.append(name)
                folder = root / name
                folder.mkdir()
                manifest = {
                    "referenceSolutions": {"postgresql": "SELECT 1"},
                    "mutantSolutions": {"postgresql": ["SELECT 2"]},
                }
                (folder / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")

            config = SlotConfig(root, {"postgresql": "pinned", "mysql": ""})
            active = 0
            max_active = 0
            lock = threading.Lock()

            def fake_job(manifest, dialect, source, purpose="validate"):
                return {"purpose": purpose, "source": source}

            def fake_execute(job, config):
                nonlocal active, max_active
                with lock:
                    active += 1
                    max_active = max(max_active, active)
                time.sleep(0.02)
                with lock:
                    active -= 1
                if job["purpose"] == "submit":
                    return {"verdict": "WA", "reasonCode": "WA"}
                return {"verdict": "AC", "reasonCode": "AC", "runtime": "fake"}

            for raw, expected in [("0", 1), ("3", 3), ("99", 4)]:
                with self.subTest(workers=raw):
                    active = 0
                    max_active = 0
                    with (
                        patch.object(integration, "preflight", return_value={"available": True}),
                        patch.object(integration, "manifest_job", side_effect=fake_job),
                        patch.object(integration, "execute_job", side_effect=fake_execute),
                        patch.dict(os.environ, {"CODENAVI_SQL_CATALOG_WORKERS": raw}),
                    ):
                        result = integration.run_catalog(config, "postgresql", root)
                    self.assertEqual(result["parallelism"], expected)
                    self.assertEqual(len(result["checks"]), 20)
                    self.assertEqual([row["problem"] for row in result["checks"]], expected_names)
                    self.assertLessEqual(max_active, expected)
                    if expected == 1:
                        self.assertEqual(max_active, 1)
                    if expected == 3:
                        self.assertGreater(max_active, 1, "catalog work must actually overlap")


if __name__ == "__main__":
    unittest.main()
