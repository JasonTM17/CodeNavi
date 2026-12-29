import os
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from codenavi_sql.execution.slots import Slot, SlotConfig
import codenavi_sql.execution.drivers.common as common
import codenavi_sql.execution.drivers.mysql as mysql
import codenavi_sql.execution.drivers.postgresql as postgresql


class SlotMountTests(unittest.TestCase):
    def test_bind_mounts_keep_current_topology(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = SlotConfig(Path(tmp), {"postgresql": "", "mysql": ""})
            slot = Slot(config, "postgresql", "a" * 32)
            self.assertEqual(slot._socket_mount(), f"type=bind,src={slot.socket_path},dst=/run/codenavi")
            self.assertEqual(
                slot._initdb_mount(),
                f"type=bind,src={slot.initdb_path},dst=/docker-entrypoint-initdb.d,readonly",
            )

    def test_ready_hook_marks_initialization_completion(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = SlotConfig(Path(tmp), {"postgresql": "", "mysql": ""})
            slot = Slot(config, "postgresql", "a" * 32)
            slot._write_ready_hook()
            hook = slot.initdb_path / "99-codenavi-ready.sh"
            self.assertEqual(hook.read_text(encoding="utf-8"), "touch /run/codenavi/init-complete\n")

    def test_relative_slot_root_rejected_before_mkdir(self):
        from codenavi_sql.contracts.errors import ConfigurationError

        rel_root = Path("relative-slot-root-must-not-be-created")
        config = SlotConfig(rel_root, {"postgresql": "", "mysql": ""})
        slot = Slot(config, "postgresql", "a" * 32)
        with (
            patch("codenavi_sql.execution.slots.preflight", return_value={"available": True}),
            patch.object(Path, "mkdir", side_effect=AssertionError("mkdir must not run before root validation")),
        ):
            with self.assertRaises(ConfigurationError) as ctx:
                slot.__enter__()
        self.assertEqual(ctx.exception.code, "INVALID_SLOT_ROOT")


class SocketReadyTests(unittest.TestCase):
    def test_final_socket_must_be_newer_than_init_marker(self):
        with tempfile.TemporaryDirectory() as tmp:
            slot = SimpleNamespace(socket_path=Path(tmp))
            self.assertFalse(common.final_socket_ready(slot, "db.sock"))
            marker = slot.socket_path / "init-complete"
            socket_file = slot.socket_path / "db.sock"
            marker.write_text("", encoding="utf-8")
            socket_file.write_text("", encoding="utf-8")
            os.utime(marker, ns=(1_000_000_000, 1_000_000_000))
            os.utime(socket_file, ns=(1_000_000_000, 1_000_000_000))
            self.assertFalse(common.final_socket_ready(slot, "db.sock"), "equal timestamps are not final")
            os.utime(socket_file, ns=(2_000_000_000, 2_000_000_000))
            self.assertTrue(common.final_socket_ready(slot, "db.sock"))
            os.utime(socket_file, ns=(500_000_000, 500_000_000))
            self.assertFalse(common.final_socket_ready(slot, "db.sock"), "an older temporary socket is not final")

    def test_drivers_wait_for_final_socket_before_transport(self):
        with tempfile.TemporaryDirectory() as tmp:
            slot = SimpleNamespace(socket_path=Path(tmp), tcp_port=None)
            with patch.object(mysql.pymysql, "connect", side_effect=AssertionError("transport called too early")):
                with self.assertRaises(mysql.pymysql.err.OperationalError):
                    mysql._connect(slot, "user", "password")
            with patch.object(postgresql.psycopg, "connect", side_effect=AssertionError("transport called too early")):
                with self.assertRaises(postgresql.psycopg.OperationalError):
                    postgresql._connect(slot, "user", "password")


if __name__ == "__main__":
    unittest.main()
