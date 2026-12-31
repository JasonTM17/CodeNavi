"""Phase 49 regression: the Docker shim must see both container-creation verbs.

The clean Slot creates its sandbox with ``docker create`` when it probes through
the container's unix socket (Linux) and with ``docker run --detach`` when it
publishes a loopback TCP port (Windows) - see
``codenavi_sql.execution.slots._base_create_args``. Both verbs print the full
container id on stdout.

``DockerSubprocessShim`` used to account only for ``create``, so on Windows
``create_attempts``, ``created_ids``, ``loopback_publish_requested`` and the
``fail_owned_removals`` injection all stayed empty. ``sql-faults-phase49`` then
asserted its container-lifecycle and port invariants over that empty set, i.e.
the probe passed without observing anything.

No container is started here: the shim's real ``subprocess`` module is replaced
by a recorder, so this regression runs in CI without Docker.
"""
from __future__ import annotations

import types
import unittest
from unittest.mock import patch

from codenavi_sql.execution import fault_probe
from codenavi_sql.execution.fault_probe import install_docker_shim

CONTAINER_ID = "a" * 64


class _Completed:
    """Mirror ``subprocess.CompletedProcess`` positional shape exactly."""

    def __init__(self, args, returncode: int, stdout: str = "", stderr: str = "") -> None:
        self.args = args
        self.returncode = returncode
        self.stdout = stdout
        self.stderr = stderr


class _FakeSubprocess:
    """Minimal stand-in for the module ``fault_probe`` calls into."""

    CompletedProcess = _Completed
    TimeoutExpired = TimeoutError

    def __init__(self, replies) -> None:
        self.replies = replies
        self.calls: list[list[str]] = []

    def run(self, cmd, *args, **kwargs):  # noqa: ANN001, ARG002
        self.calls.append(list(cmd))
        for matcher, returncode, stdout in self.replies:
            if matcher(cmd):
                return _Completed(list(cmd), returncode, stdout)
        return _Completed(list(cmd), 0, "")


def _fake_slots_module():
    return types.SimpleNamespace(subprocess=types.SimpleNamespace())


def _is(cmd, needle: str) -> bool:
    return needle in cmd


class DockerShimCreationVerbTest(unittest.TestCase):
    def _run(self, *, create_argv: list[str], publish: bool, fail_owned_removals: bool = False):
        replies = [
            (lambda cmd: cmd[1] in ("create", "run"), 0, CONTAINER_ID),
            (lambda cmd: cmd[1] == "port", 0, "127.0.0.1:54321\n"),
            (lambda cmd: cmd[1] == "rm", 0, ""),
        ]
        fake = _FakeSubprocess(replies)
        slots = _fake_slots_module()
        with patch.object(fault_probe, "subprocess", fake):
            with install_docker_shim(slots, fail_owned_removals=fail_owned_removals) as shim:
                publish_args = ["--publish", "127.0.0.1::5432"] if publish else []
                slots.subprocess.run(["docker", *create_argv, *publish_args, "image", "server"])
                slots.subprocess.run(["docker", "port", CONTAINER_ID, "5432/tcp"])
                if fail_owned_removals:
                    slots.subprocess.run(["docker", "rm", CONTAINER_ID])
        return shim

    def test_run_detach_is_a_creation_attempt(self) -> None:
        shim = self._run(create_argv=["run", "--detach", "--name", "codenavi-sql-x"], publish=True)
        self.assertEqual(
            shim.create_attempts,
            1,
            "docker run --detach creates a container and must be counted (Windows slot path)",
        )

    def test_run_detach_records_the_container_id_from_stdout(self) -> None:
        shim = self._run(create_argv=["run", "--detach", "--name", "codenavi-sql-x"], publish=True)
        self.assertIn(CONTAINER_ID, shim.created_ids)
        self.assertEqual(shim.observed_port_hosts, {"127.0.0.1"})
        self.assertEqual(shim.observed_ports, [54321])

    def test_run_detach_loopback_publish_is_observed(self) -> None:
        shim = self._run(create_argv=["run", "--detach", "--name", "codenavi-sql-x"], publish=True)
        self.assertEqual(
            shim.loopback_publish_requested,
            1,
            "the Windows slot publishes 127.0.0.1::<port>; the shim must see that request",
        )

    def test_create_still_records_everything(self) -> None:
        shim = self._run(create_argv=["create", "--name", "codenavi-sql-x"], publish=True)
        self.assertEqual(shim.create_attempts, 1)
        self.assertIn(CONTAINER_ID, shim.created_ids)
        self.assertEqual(shim.loopback_publish_requested, 1)

    def test_owned_removal_injection_reaches_run_detach_containers(self) -> None:
        shim = self._run(
            create_argv=["run", "--detach", "--name", "codenavi-sql-x"],
            publish=True,
            fail_owned_removals=True,
        )
        self.assertEqual(shim.rm_calls, 1)
        self.assertEqual(
            shim.rm_failures_injected,
            1,
            "the injection must match a container the shim created via docker run --detach",
        )

    def test_name_prefix_rewrite_and_foreign_removal_are_unchanged(self) -> None:
        replies = [
            (lambda cmd: cmd[1] in ("create", "run"), 0, CONTAINER_ID),
            (lambda cmd: cmd[1] == "rm", 0, ""),
        ]
        fake = _FakeSubprocess(replies)
        slots = _fake_slots_module()
        with patch.object(fault_probe, "subprocess", fake):
            with install_docker_shim(slots, name_prefix="codenavi-tc49-", fail_owned_removals=True) as shim:
                slots.subprocess.run(["docker", "run", "--detach", "--name", "codenavi-sql-x", "image"])
                slots.subprocess.run(["docker", "rm", "b" * 64])
        self.assertEqual(shim.name_rewrites, 1)
        self.assertEqual(shim.translated_commands, 1)
        self.assertEqual(shim.rm_calls, 1)
        self.assertEqual(shim.rm_failures_injected, 0, "a foreign container is never intercepted")


if __name__ == "__main__":
    unittest.main()
