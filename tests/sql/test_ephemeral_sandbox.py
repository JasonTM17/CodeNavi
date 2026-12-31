"""V3-P1-T04 (sandbox half): ephemeral database isolation on internal containers.

The live PostgreSQL/MySQL drop path needs `--profile judge` compose services, so
these tests pin the pure decisions and the fail-closed configuration the runtime
gate depends on: unique per-attempt databases/roles, no docker socket, and a
cleanup that either removes the attempt or quarantines it.
"""
from __future__ import annotations

from contextlib import contextmanager
import os
from pathlib import Path
import re
import socket
import tempfile
import threading
import unittest
from unittest.mock import patch

from codenavi_sql.contracts.errors import ConfigurationError, JudgeError
from codenavi_sql.execution.slots import (
    DOCKER_MODE,
    EPHEMERAL_MODE,
    SandboxTarget,
    Slot,
    SlotConfig,
    preflight,
)


class FakeCursor:
    def __init__(self, log: list[str]) -> None:
        self.log = log

    def execute(self, statement, args=None):  # noqa: ANN001
        rendered = statement if isinstance(statement, str) else str(statement)
        self.log.append(rendered if args is None else f"{rendered} {args}")
        return self

    def fetchall(self):
        return []

    def fetchone(self):
        return None

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False


class FakeConnection:
    def __init__(self, log: list[str]) -> None:
        self.log = log

    def execute(self, statement, args=None):  # noqa: ANN001
        self.log.append(statement if isinstance(statement, str) else str(statement))
        return FakeCursor(self.log)

    def cursor(self):
        return FakeCursor(self.log)

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False


def ephemeral_config(root: Path, dialect: str = "postgresql", **target_overrides) -> SlotConfig:
    target = SandboxTarget(
        host=target_overrides.get("host", "127.0.0.1"),
        port=target_overrides.get("port", 1),
        admin_user="codenavi_sandbox_admin",
        admin_password="test-only-sandbox-secret",
    )
    return SlotConfig(root, {"postgresql": "", "mysql": ""}, mode=EPHEMERAL_MODE, targets={dialect: target})


class EphemeralConfigTest(unittest.TestCase):
    def test_from_env_selects_ephemeral_targets_and_rejects_bad_ports(self):
        env = {
            "CODENAVI_SQL_SANDBOX_MODE": "ephemeral",
            "CODENAVI_PG_SANDBOX_HOST": "sql-sandbox-pg",
            "CODENAVI_PG_SANDBOX_PORT": "5432",
            "CODENAVI_PG_SANDBOX_PASSWORD": "sandbox-secret",
            "CODENAVI_MYSQL_SANDBOX_HOST": "sql-sandbox-mysql",
            "CODENAVI_MYSQL_SANDBOX_PASSWORD": "sandbox-secret",
        }
        with patch.dict(os.environ, env, clear=False):
            config = SlotConfig.from_env()
        self.assertEqual(config.mode, EPHEMERAL_MODE)
        self.assertEqual(config.targets["postgresql"].host, "sql-sandbox-pg")
        self.assertEqual(config.targets["postgresql"].admin_user, "codenavi_sandbox_admin")
        self.assertEqual(config.targets["mysql"].port, 3306)
        self.assertEqual(config.targets["mysql"].admin_user, "root")

        with patch.dict(os.environ, {**env, "CODENAVI_PG_SANDBOX_PORT": "not-a-port"}, clear=False):
            with self.assertRaises(ConfigurationError) as bad:
                SlotConfig.from_env()
        self.assertEqual(bad.exception.code, "INVALID_SANDBOX_TARGET")

        with patch.dict(os.environ, {**env, "CODENAVI_PG_SANDBOX_PORT": "70000"}, clear=False):
            with self.assertRaises(ConfigurationError):
                SlotConfig.from_env()

    def test_preflight_is_fail_closed_without_a_target_or_admin_secret(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            missing = preflight(SlotConfig(root, {"postgresql": ""}, mode=EPHEMERAL_MODE), "postgresql")
            self.assertFalse(missing["available"])
            self.assertEqual(missing["reasonCode"], "SANDBOX_TARGET_REQUIRED")

            no_secret = preflight(
                SlotConfig(
                    root,
                    {"postgresql": ""},
                    mode=EPHEMERAL_MODE,
                    targets={"postgresql": SandboxTarget("127.0.0.1", 1, "admin", "")},
                ),
                "postgresql",
            )
            self.assertEqual(no_secret["reasonCode"], "SANDBOX_TARGET_REQUIRED")

    def test_preflight_reports_sandbox_unavailable_when_the_container_is_down(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = ephemeral_config(Path(tmp), port=1)
            result = preflight(config, "postgresql")
            self.assertFalse(result["available"])
            self.assertEqual(result["reasonCode"], "SANDBOX_UNAVAILABLE")

    def test_preflight_reports_the_ephemeral_backend_when_the_sandbox_answers(self):
        listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        listener.bind(("127.0.0.1", 0))
        listener.listen(1)
        port = listener.getsockname()[1]
        stop = threading.Event()

        def accept_once():
            while not stop.is_set():
                try:
                    listener.settimeout(0.2)
                    connection, _ = listener.accept()
                    connection.close()
                except OSError:
                    continue

        thread = threading.Thread(target=accept_once, daemon=True)
        thread.start()
        self.addCleanup(lambda: (stop.set(), listener.close()))
        with tempfile.TemporaryDirectory() as tmp:
            config = ephemeral_config(Path(tmp), port=port)
            result = preflight(config, "postgresql")
        self.assertTrue(result["available"])
        self.assertEqual(result["mode"], EPHEMERAL_MODE)


class EphemeralSlotTest(unittest.TestCase):
    def test_ephemeral_names_are_unique_per_attempt_and_docker_names_stay_stable(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = ephemeral_config(Path(tmp))
            first = Slot(config, "postgresql", "attempt-1")
            second = Slot(config, "postgresql", "attempt-2")
            self.assertEqual(first.backend, EPHEMERAL_MODE)
            self.assertRegex(first.database, r"^codenavi_[a-f0-9]{32}$")
            self.assertRegex(first.author_role, r"^cna_[a-f0-9]{24}$")
            self.assertRegex(first.candidate_role, r"^cnc_[a-f0-9]{24}$")
            self.assertNotEqual(first.database, second.database)
            self.assertNotEqual(first.author_role, second.author_role)
            self.assertEqual(first.admin_user, "codenavi_sandbox_admin")
            self.assertEqual((first.host, first.port), ("127.0.0.1", 1))

            docker = Slot(SlotConfig(Path(tmp), {"postgresql": ""}), "postgresql", "attempt-3")
            self.assertEqual(docker.backend, DOCKER_MODE)
            self.assertEqual(docker.database, "codenavi")
            self.assertEqual(docker.author_role, "codenavi_author")

    def test_role_names_fit_the_mysql_32_character_user_limit(self):
        """A07: MySQL 8 rejects CREATE USER beyond 32 characters with ERROR 1470."""
        with tempfile.TemporaryDirectory() as tmp:
            roles = set()
            for dialect in ("postgresql", "mysql"):
                config = ephemeral_config(Path(tmp), dialect)
                for _ in range(64):
                    slot = Slot(config, dialect, "attempt-budget")
                    for role in (slot.author_role, slot.candidate_role):
                        self.assertLessEqual(len(role), 32, role)
                        self.assertLessEqual(len(role), 28, role)
                        self.assertTrue(role.startswith(("cna_", "cnc_")))
                        roles.add(role)
            self.assertGreaterEqual(len(roles), 128, "role names must stay collision free")

    def test_ephemeral_enter_creates_an_owned_database_and_records_no_container(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = ephemeral_config(Path(tmp))
            slot = Slot(config, "postgresql", "attempt-create")
            log: list[str] = []
            with patch.object(Slot, "_admin_connection", lambda self, database=None: FakeConnection(log)), \
                 patch("codenavi_sql.execution.slots.preflight", return_value={"available": True, "mode": EPHEMERAL_MODE}):
                with slot:
                    self.assertEqual(slot.manifest["backend"], EPHEMERAL_MODE)
                    self.assertEqual(slot.manifest["database"], slot.database)
                    self.assertIsNone(slot.manifest["containerId"])
            joined = "\n".join(log)
            self.assertIn("CREATE DATABASE", joined)
            self.assertIn(slot.database, joined)
            self.assertIn("DROP DATABASE IF EXISTS", joined)

    def test_cleanup_drops_the_database_and_removes_the_slot_directory(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = ephemeral_config(Path(tmp))
            slot = Slot(config, "mysql", "attempt-drop")
            log: list[str] = []
            slot.path.mkdir(mode=0o700)
            slot.socket_path.mkdir(mode=0o777)
            slot.manifest = {"version": 1, "slotId": slot.id, "dialect": "mysql", "backend": EPHEMERAL_MODE,
                             "database": slot.database, "authorRole": slot.author_role,
                             "candidateRole": slot.candidate_role, "expiresAt": 0, "state": "ready"}
            with patch.object(Slot, "_admin_connection", lambda self, database=None: FakeConnection(log)), \
                 patch.object(Slot, "_database_exists", lambda self: False):
                slot.cleanup()
            joined = "\n".join(log)
            self.assertIn(f"DROP DATABASE IF EXISTS `{slot.database}`", joined)
            self.assertIn(slot.author_role, joined)
            self.assertIn(slot.candidate_role, joined)
            self.assertIn("DROP USER IF EXISTS", joined)
            self.assertFalse(slot.path.exists())

    def test_cleanup_quarantines_when_the_database_survives(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = ephemeral_config(Path(tmp))
            slot = Slot(config, "postgresql", "attempt-quarantine")
            slot.path.mkdir(mode=0o700)
            slot.socket_path.mkdir(mode=0o777)
            slot.manifest = {"version": 1, "slotId": slot.id, "dialect": "postgresql", "backend": EPHEMERAL_MODE,
                             "database": slot.database, "authorRole": slot.author_role,
                             "candidateRole": slot.candidate_role, "expiresAt": 0, "state": "ready"}
            with patch.object(Slot, "_drop_ephemeral", lambda self: None), \
                 patch.object(Slot, "_database_exists", lambda self: True):
                with self.assertRaises(JudgeError) as failed:
                    slot.cleanup()
            self.assertEqual(failed.exception.code, "SLOT_CLEANUP_FAILED")
            manifest = (slot.path / "manifest.json").read_text(encoding="utf-8")
            self.assertIn("quarantined", manifest)

    def test_terminate_only_targets_the_attempt_roles(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = ephemeral_config(Path(tmp), "mysql")
            slot = Slot(config, "mysql", "attempt-kill")
            log: list[str] = []
            with patch.object(Slot, "_admin_connection", lambda self, database=None: FakeConnection(log)):
                slot.terminate()
            self.assertIn("information_schema.processlist", "\n".join(log))
            self.assertIn(slot.database, "\n".join(log))

    def test_ephemeral_slots_never_claim_container_isolation_evidence(self):
        with tempfile.TemporaryDirectory() as tmp:
            slot = Slot(ephemeral_config(Path(tmp)), "postgresql", "attempt-evidence")
            evidence = slot.isolation_evidence()
            self.assertEqual(evidence["backend"], EPHEMERAL_MODE)
            self.assertFalse(evidence["productionIsolationEvidence"])
            self.assertIsNone(slot.usage())
            self.assertFalse(slot.was_oom_killed())

    def test_identifier_budget_stays_inside_database_and_role_limits(self):
        with tempfile.TemporaryDirectory() as tmp:
            slot = Slot(ephemeral_config(Path(tmp)), "postgresql", "attempt-budget")
            for value in (slot.database, slot.author_role, slot.candidate_role):
                self.assertLessEqual(len(value), 63)
                self.assertRegex(value, r"^[a-z][a-z0-9_]*$")

    def test_pg_cleanup_skips_drop_owned_for_roles_that_no_longer_exist(self):
        """A07: DROP OWNED BY on a vanished role raises UndefinedObject."""

        class MissingRoleConnection:
            def __init__(self, log: list[str]) -> None:
                self.log = log

            def execute(self, statement, args=None):  # noqa: ANN001
                rendered = statement if isinstance(statement, str) else str(statement)
                self.log.append(rendered if args is None else f"{rendered} {args}")
                return FakeCursor(self.log)

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

        with tempfile.TemporaryDirectory() as tmp:
            slot = Slot(ephemeral_config(Path(tmp)), "postgresql", "attempt-pg-guard")
            log: list[str] = []
            with patch.object(Slot, "_admin_connection", lambda self, database=None: MissingRoleConnection(log)):
                slot._drop_ephemeral()
            joined = "\n".join(log)
            self.assertIn("pg_roles", joined)
            self.assertNotIn("DROP OWNED BY", joined)
            self.assertEqual(joined.count("DROP ROLE IF EXISTS"), 2)
            self.assertIn(slot.author_role, joined)
            self.assertIn(slot.candidate_role, joined)

    def test_pg_cleanup_drops_owned_only_for_a_live_role(self):
        class LiveRoleCursor(FakeCursor):
            def fetchone(self):
                return (1,)

        class LiveRoleConnection:
            def __init__(self, log: list[str]) -> None:
                self.log = log

            def execute(self, statement, args=None):  # noqa: ANN001
                rendered = statement if isinstance(statement, str) else str(statement)
                self.log.append(rendered if args is None else f"{rendered} {args}")
                return LiveRoleCursor(self.log)

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

        with tempfile.TemporaryDirectory() as tmp:
            slot = Slot(ephemeral_config(Path(tmp)), "postgresql", "attempt-pg-live")
            log: list[str] = []
            with patch.object(Slot, "_admin_connection", lambda self, database=None: LiveRoleConnection(log)):
                slot._drop_ephemeral()
            joined = "\n".join(log)
            self.assertEqual(joined.count("DROP OWNED BY"), 2)
            self.assertEqual(joined.count("DROP ROLE IF EXISTS"), 2)

    def test_terminate_ignores_mysql_errno_1094_for_an_already_gone_session(self):
        """A25: KILL racing a session that already ended reports errno 1094."""

        class KillCursor:
            def __init__(self, thread_ids: list[int], errno: int | None) -> None:
                self.thread_ids = thread_ids
                self.errno = errno
                self.statements: list[str] = []

            def execute(self, statement, args=None):  # noqa: ANN001
                rendered = statement if isinstance(statement, str) else str(statement)
                self.statements.append(rendered)
                if rendered.startswith("KILL ") and self.errno is not None:
                    import pymysql

                    raise pymysql.err.ProgrammingError(self.errno, "Unknown thread id")
                return self

            def fetchall(self):
                return [(thread_id,) for thread_id in self.thread_ids]

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

        class KillConnection:
            def __init__(self, thread_ids: list[int], errno: int | None) -> None:
                self.cursor_obj = KillCursor(thread_ids, errno)

            def cursor(self):
                return self.cursor_obj

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

        with tempfile.TemporaryDirectory() as tmp:
            slot = Slot(ephemeral_config(Path(tmp), "mysql"), "mysql", "attempt-kill-race")
            connection = KillConnection([11, 12], errno=1094)
            with patch.object(Slot, "_admin_connection", lambda self, database=None: connection):
                slot._terminate_ephemeral()
            self.assertIn("KILL 11", connection.cursor_obj.statements)
            self.assertIn("KILL 12", connection.cursor_obj.statements)

            failed = KillConnection([11], errno=1205)
            with patch.object(Slot, "_admin_connection", lambda self, database=None: failed):
                with self.assertRaises(JudgeError) as raised:
                    slot._terminate_ephemeral()
            self.assertEqual(raised.exception.code, "SLOT_TERMINATION_FAILED")


if __name__ == "__main__":
    unittest.main()
