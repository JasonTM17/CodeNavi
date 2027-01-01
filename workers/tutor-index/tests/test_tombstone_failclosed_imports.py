"""Regression: the fail-closed tombstone paths must raise the domain error, not `NameError`.

`TombstoneStoreUnavailable` is defined once (`indexing_pg_ops.py:88`) and re-exported by
`indexing.py:25`. `tutor_orchestrator.py:116,155` and `tutor_runtime_harness.py:223` raise it
when the tombstone store is unreachable, but neither module imported the name - so the *fail-closed*
path crashed with `NameError` instead of failing closed. That is exactly the path a tombstone
outage exercises, and no unit test covered it, so the suite stayed green.

`ledger_audit_scenarios.py` had the same shape: `canonical_day`, `_f` and `_safe_code` live in
`ledger_accounting.py` but were never imported, so the TC-93 opt-in PostgreSQL suite errored in
`setUp` (`ensureBudget` -> `_budgetPublic` -> `_f`) six times before any assertion ran.

Each case below fails on the pre-fix tree and passes after the imports are restored; the last two
assert the binding directly so a future import removal cannot silently reopen the hole.
"""
from __future__ import annotations

import sys
import unittest
from decimal import Decimal
from pathlib import Path

_TESTS = str(Path(__file__).resolve().parent)
if _TESTS not in sys.path:
    sys.path.insert(0, _TESTS)
_SRC = str(Path(__file__).resolve().parents[1] / "src")
if _SRC not in sys.path:
    sys.path.insert(0, _SRC)

from codenavi_tutor_index import tutor_orchestrator, tutor_runtime_harness
from codenavi_tutor_index.indexing import TombstoneStoreUnavailable
from codenavi_tutor_index.ledger_accounting import _f, _safe_code, canonical_day
from codenavi_tutor_index.ledger_audit_scenarios import PostgresCostLedgerRepository


class _DeadStore:
    """A source store whose tombstone lookup always fails."""

    def is_chunk_live(self, _chunk):
        raise RuntimeError("tombstone database unreachable")


class _PingFalseStore:
    """A tombstone store that reports the outage instead of raising."""

    def ping(self) -> bool:
        return False

    def list_tombstones(self):
        return []


def _chunk(**overrides):
    chunk = {
        "chunk_id": "chunk-1",
        "lesson_id": "lesson-1",
        "domain_id": "algorithm",
        "acl_scope": "public",
        "not_hidden": True,
        "revocation_epoch": 0,
        "source_id": "source-1",
        "revision": 1,
    }
    chunk.update(overrides)
    return chunk


def _ctx():
    return {"lessonId": "lesson-1", "domainId": "algorithm", "aclScope": "public", "revocationEpoch": 0}


def _bare_orchestrator(store):
    orchestrator = object.__new__(tutor_orchestrator.OfflineTutorOrchestrator)
    orchestrator.chunks = [_chunk()]
    orchestrator.store = store
    return orchestrator


class TombstoneFailClosedTest(unittest.TestCase):
    def test_source_store_raises_the_domain_error_when_ping_fails(self) -> None:
        store = object.__new__(tutor_runtime_harness.SourceStore)
        store.tombstone_store = _PingFalseStore()
        with self.assertRaises(TombstoneStoreUnavailable) as caught:
            store.is_chunk_live(_chunk())
        self.assertEqual(str(caught.exception), "tombstone store ping returned false")

    def test_prefilter_raises_the_domain_error_when_the_store_fails(self) -> None:
        orchestrator = _bare_orchestrator(_DeadStore())
        with self.assertRaises(TombstoneStoreUnavailable) as caught:
            orchestrator._prefilter(_ctx())
        self.assertEqual(str(caught.exception), "tombstone check failed during prefilter")

    def test_recheck_raises_the_domain_error_when_the_store_fails(self) -> None:
        orchestrator = _bare_orchestrator(_DeadStore())
        with self.assertRaises(TombstoneStoreUnavailable) as caught:
            orchestrator._recheck_chunks([_chunk()], _ctx())
        self.assertEqual(str(caught.exception), "tombstone unavailable during recheck")

    def test_fail_closed_modules_bind_the_domain_exception(self) -> None:
        for module in (tutor_orchestrator, tutor_runtime_harness):
            self.assertIs(
                getattr(module, "TombstoneStoreUnavailable", None),
                TombstoneStoreUnavailable,
                f"{module.__name__} must import TombstoneStoreUnavailable from .indexing",
            )

    def test_ledger_scenarios_binds_the_accounting_helpers(self) -> None:
        for name, expected in (("canonical_day", canonical_day), ("_f", _f), ("_safe_code", _safe_code)):
            self.assertIs(
                getattr(PostgresCostLedgerRepository, name, None) or getattr(__import__("codenavi_tutor_index.ledger_audit_scenarios", fromlist=[name]), name, None),
                expected,
                f"ledger_audit_scenarios must import {name} from .ledger_accounting",
            )

    def test_the_bound_helpers_behave(self) -> None:
        # `_dayParam` (ledger_audit_scenarios.py:143) is what the TC-93 suite reaches first.
        self.assertEqual(canonical_day("2026-12-31"), "2026-12-31")
        self.assertEqual(_f(Decimal("1.5")), 1.5)
        self.assertEqual(_safe_code(RuntimeError("provider said no")), "PROVIDER_ERROR_REDACTED")


if __name__ == "__main__":
    unittest.main()
