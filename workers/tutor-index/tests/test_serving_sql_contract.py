"""A25 serving-path contract: indexed ranked SQL, bounded cache, restarts, rollback.

These checks run with a deterministic in-memory DB-API double, so they prove the
Python decisions (query shape, candidate bound, cache bound, epoch/checksum
guards) without a live PostgreSQL 17 container. Live PG behaviour stays a
Docker-only proof (NOT_RUN on a Windows host).
"""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

_SRC = str(Path(__file__).resolve().parents[1] / "src")
if _SRC not in sys.path:
    sys.path.insert(0, _SRC)

from codenavi_tutor_index.indexing import (  # noqa: E402
    BlueGreenIndexManager,
    FailClosedServingService,
    InMemoryTombstoneStore,
    SnapshotVerificationError,
)
from codenavi_tutor_index.indexing_pg_ops import search_keyword_sql  # noqa: E402

GATE1 = {"domainId": "codenavi-public", "aclScope": "public", "revocationEpoch": 0, "notHidden": True}


class FakeDescription:
    def __init__(self, names: list[str]) -> None:
        self._names = names

    def __iter__(self):
        return iter(SimpleDescription(name) for name in self._names)


class SimpleDescription:
    def __init__(self, name: str) -> None:
        self.name = name


ROW_NAMES = ["chunk_id", "source_id", "revision", "domain_id", "acl_scope", "revocation_epoch",
             "start_pos", "end_pos", "content_norm", "pillar"]


class FakeCursor:
    def __init__(self, state: dict, log: list[str], params: list) -> None:
        self._state = state
        self._log = log
        self._params = params
        self.description = FakeDescription(ROW_NAMES)
        self._rows: list = []

    def execute(self, statement, args=None):  # noqa: ANN001
        sql = statement if isinstance(statement, str) else str(statement)
        self._log.append(sql)
        if args is not None:
            self._params.append(args)
        if "ORDER BY score DESC" in sql:
            self._rows = self._state.get("ranked", [])
        elif "chunk_id = ANY" in sql:
            self._rows = self._state.get("rows", [])
        elif "expected_chunk_count" in sql:
            self._rows = self._state.get("snapshot", [])
        elif "SELECT chunk_id, text_hash" in sql:
            self._rows = self._state.get("chunk_pairs", [])
        else:
            self._rows = self._state.get("other", [])
        return self

    def fetchall(self):
        return self._rows

    def fetchone(self):
        return self._rows[0] if self._rows else None

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False


class FakeConnection:
    def __init__(self, state: dict, log: list[str], params: list) -> None:
        self._state = state
        self._log = log
        self._params = params

    def cursor(self):
        return FakeCursor(self._state, self._log, self._params)

    def commit(self):
        return None

    def rollback(self):
        return None

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False


def factory_for(state: dict, log: list[str], params: list):
    def factory(_autocommit: bool = True):
        return FakeConnection(state, log, params)

    return factory


class SearchWeightConfigTest(unittest.TestCase):
    def test_nested_sql_weights_are_applied_and_top_level_keys_still_work(self):
        log: list[str] = []
        params: list = []
        factory = factory_for({"ranked": []}, log, params)
        search_keyword_sql(
            factory,
            "tổng tiền",
            gate1_ctx=GATE1,
            top_k=3,
            config={"sqlWeights": {"foldedTsRankWeight": 2.5, "exactTokenWeight": 7.0}},
        )
        bound = params[-1]
        self.assertEqual(bound["w_f"], 2.5)
        self.assertEqual(bound["w_ex"], 7.0)
        self.assertEqual(bound["w_d"], 0.6, "unset weights keep the pinned defaults")

        log.clear()
        params.clear()
        search_keyword_sql(factory, "tổng tiền", gate1_ctx=GATE1, top_k=3, config={"foldedTsRankWeight": 4.0})
        self.assertEqual(params[-1]["w_f"], 4.0)


class ServingPathTest(unittest.TestCase):
    def _service(self, state: dict, journal: Path) -> tuple[FailClosedServingService, list[str], list]:
        log: list[str] = []
        params: list = []
        svc = FailClosedServingService(
            factory_for(state, log, params),
            InMemoryTombstoneStore(),
            str(journal),
            read_gate_open=True,
        )
        return svc, log, params

    def test_retrieve_uses_ranked_bounded_sql_and_the_active_index(self):
        rows = [
            ("c1", "src-1", 1, "codenavi-public", "public", 0, 0, 10, "tổng tiền tố hàng đầu", "sql"),
            ("c2", "src-2", 1, "codenavi-public", "public", 0, 10, 20, "tổng tiền thứ hai", "sql"),
        ]
        state = {
            "ranked": [("c2", "src-2", 1, 0.9), ("c1", "src-1", 1, 0.5)],
            "rows": rows,
        }
        with_path = Path(self.enterContext(_TmpDir()))
        svc, log, params = self._service(state, with_path / "journal.jsonl")
        out = svc.retrieve("tổng tiền", GATE1, limit=2)
        ranked_sql = [sql for sql in log if "ORDER BY score DESC" in sql]
        self.assertEqual(len(ranked_sql), 1, "the serving path must use the indexed ranked query")
        self.assertIn("LIMIT %(lim)s", ranked_sql[0])
        self.assertEqual(params[-2]["lim"], svc._candidate_limit(2))
        self.assertLessEqual(params[-2]["lim"], FailClosedServingService.MAX_CANDIDATE_ROWS)
        id_sql = [sql for sql in log if "chunk_id = ANY" in sql]
        self.assertEqual(len(id_sql), 1)
        self.assertEqual(params[-1][4], ["c2", "c1"], "materialization is bounded to the ranked ids")
        self.assertEqual(out["fromCache"], False)
        self.assertEqual([c["chunk_id"] for c in out["results"]], ["c2", "c1"], "SQL rank order is preserved")

    def test_cache_is_bounded_and_eviction_starts_with_the_oldest_key(self):
        with_path = Path(self.enterContext(_TmpDir()))
        svc, _log, _params = self._service({"ranked": [], "rows": []}, with_path / "journal.jsonl")
        svc.MAX_CACHE_ENTRIES = 3
        for index in range(5):
            svc._cache_store(("q", index), [{"chunk_id": f"c{index}"}])
        self.assertEqual(len(svc.cache), 3)
        self.assertNotIn(("q", 0), svc.cache)
        self.assertNotIn(("q", 1), svc.cache)
        self.assertIn(("q", 4), svc.cache)

    def test_restore_serving_restores_the_highest_replayed_revocation_epoch(self):
        with_path = Path(self.enterContext(_TmpDir()))
        journal = with_path / "journal.jsonl"
        journal.write_text(
            '{"type":"tombstone","sourceId":"src-1","revision":2,"revocationEpoch":7,"reason":"replay"}\n'
            '{"type":"tombstone","sourceId":"src-2","revision":3,"revocationEpoch":11,"reason":"replay"}\n',
            encoding="utf-8",
        )
        svc, _log, _params = self._service({"ranked": [], "rows": []}, journal)
        self.assertGreater(svc.local_epoch, -1)
        self.assertEqual(svc.local_epoch, 0)
        self.assertTrue(svc.restore_serving())
        self.assertEqual(svc.local_epoch, 11, "a restart must adopt the highest replayed epoch")


class RollbackChecksumTest(unittest.TestCase):
    def test_rollback_rejects_a_target_whose_chunk_checksum_mismatches(self):
        state = {"snapshot": [(1, "a" * 64)], "chunk_pairs": [("c1", "deadbeef")]}
        manager = BlueGreenIndexManager(factory_for(state, [], []))
        with self.assertRaises(SnapshotVerificationError) as rejected:
            manager.rollback_pointer_atomic("snap-corrupt")
        self.assertIn("checksum", str(rejected.exception))

    def test_rollback_accepts_a_target_whose_count_and_checksum_match(self):
        import hashlib

        pairs = [("c1", "deadbeef")]
        checksum = hashlib.sha256("\n".join(f"{cid}:{h}" for cid, h in pairs).encode("utf-8")).hexdigest()
        state = {"snapshot": [(len(pairs), checksum)], "chunk_pairs": pairs}
        manager = BlueGreenIndexManager(factory_for(state, [], []))
        manager.rollback_pointer_atomic("snap-ok")


class _TmpDir:
    """Tiny temporary-directory context manager used by enterContext."""

    def __enter__(self) -> Path:
        import tempfile

        self._tmp = tempfile.TemporaryDirectory()
        return Path(self._tmp.name)

    def __exit__(self, *_args):
        self._tmp.cleanup()
        return False


if __name__ == "__main__":
    unittest.main()
