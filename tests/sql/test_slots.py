import json
import os
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from codenavi_sql.execution.slots import Slot, SlotConfig, preflight
import codenavi_sql.execution.drivers.common as common
import codenavi_sql.execution.drivers.mysql as mysql
import codenavi_sql.execution.drivers.postgresql as postgresql


class SlotMountTests(unittest.TestCase):
    def test_preflight_rechecks_host_and_digest_on_each_slot(self):
        image = "postgres:17@sha256:" + "a"*64
        info = dict(OSType="linux", MemoryLimit=True, PidsLimit=True, CPUCfsQuota=True,
                    SecurityOptions=["name=seccomp"])
        metadata = dict(RepoDigests=[image], Id="fixture")

        def probe(_config, args, **_kwargs):
            return SimpleNamespace(stdout=json.dumps(info if args[0] == "info" else [metadata]))

        with tempfile.TemporaryDirectory() as tmp, patch("codenavi_sql.execution.slots._docker", side_effect=probe):
            config = SlotConfig(Path(tmp), {"postgresql": image})
            self.assertTrue(preflight(config, "postgresql")["available"])
            metadata["RepoDigests"] = []
            self.assertEqual(preflight(config, "postgresql")["reasonCode"], "ENGINE_DIGEST_MISMATCH")
            info["SecurityOptions"] = []
            self.assertEqual(preflight(config, "postgresql")["reasonCode"], "SECCOMP_REQUIRED")

    def test_disposable_bootstrap_retains_limits_and_cleanup(self):
        for dialect in ("mysql", "postgresql"):
            with self.subTest(dialect=dialect), tempfile.TemporaryDirectory() as tmp:
                calls = []
                def docker(_config, args, **opts):
                    calls.append((args, opts.get("env", {})))
                    return SimpleNamespace(stdout={"create": "a"*64, "run": "a"*64,
                                                   "port": "127.0.0.1:32123"}.get(args[0], ""))

                with patch("codenavi_sql.execution.slots.preflight", return_value={"available": True}), \
                     patch("codenavi_sql.execution.slots._docker", side_effect=docker):
                    with Slot(SlotConfig(Path(tmp), {dialect: "fixture"}), dialect, "test") as slot:
                        self.assertTrue(slot.path.exists())
                args, env = calls[0]
                self.assertIn("--read-only", args)
                self.assertIn("--pull=never", args)
                self.assertIn("no-new-privileges", args)
                self.assertNotIn(slot.password, args)
                self.assertFalse(slot.path.exists())
                self.assertEqual([a[0] for a, _ in calls][-2:], ["rm", "ps"])
                if os.name == "nt":
                    self.assertEqual([a[0] for a, _ in calls][:2], ["run", "port"])
                    self.assertIn("--detach", args)
                if dialect == "mysql":
                    self.assertEqual(env["MYSQL_INITDB_SKIP_TZINFO"], "1")
                    self.assertIn("--default-time-zone=+00:00", args)
                else:
                    self.assertIn("--no-sync", env["POSTGRES_INITDB_ARGS"])
                    self.assertTrue(any(a.startswith("/var/lib/postgresql/data:rw,") for a in args))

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


class MysqlReadTimeoutTest(unittest.TestCase):
    """A25: the socket read timeout must follow the approved job budget."""

    def test_read_timeout_covers_the_whole_budget_plus_slack(self):
        self.assertEqual(mysql._read_timeout_seconds(2000), 5.0)
        self.assertEqual(mysql._read_timeout_seconds(8000), 9.0)
        self.assertEqual(mysql._read_timeout_seconds(30000), 31.0)
        self.assertEqual(mysql._read_timeout_seconds("bad"), 5.0)

    def test_connect_passes_the_derived_read_timeout_to_pymysql(self):
        captured = {}

        def connect(**kwargs):
            captured.update(kwargs)
            return SimpleNamespace(client_flag=0, open=True, close=lambda: None)

        slot = SimpleNamespace(socket_path=None, tcp_port=None, port=3306, host="127.0.0.1", database="codenavi")
        with patch.object(mysql.pymysql, "connect", side_effect=connect):
            mysql._connect(slot, "user", "password", mysql._read_timeout_seconds(8000))
        self.assertEqual(captured["read_timeout"], 9.0)
        self.assertEqual(captured["write_timeout"], 5)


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
            slot = SimpleNamespace(socket_path=Path(tmp), tcp_port=None, port=None)
            with patch.object(mysql.pymysql, "connect", side_effect=AssertionError("transport called too early")):
                with self.assertRaises(mysql.pymysql.err.OperationalError):
                    mysql._connect(slot, "user", "password")
            with patch.object(postgresql.psycopg, "connect", side_effect=AssertionError("transport called too early")):
                with self.assertRaises(postgresql.psycopg.OperationalError):
                    postgresql._connect(slot, "user", "password")


if __name__ == "__main__":
    unittest.main()
