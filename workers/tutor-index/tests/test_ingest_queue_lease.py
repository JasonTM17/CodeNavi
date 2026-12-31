"""A25: the tutor embedding queue must not wedge a row in ``claimed``.

Two layers are covered:

* offline (always runs): the release-on-failure path and the lease/attempt
  contract the claim and ack statements must carry, driven through a recording
  fake connection;
* PostgreSQL 17 (skipped when no Docker daemon is reachable): an abandoned
  claim is reclaimed once its lease expired, only its live owner may ack it,
  and a row that spent its attempt budget is retired instead of cycling.
"""
from __future__ import annotations

import shutil
import subprocess
import sys
import unittest
from contextlib import contextmanager
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
SRC = ROOT / "workers" / "tutor-index" / "src"
if str(SRC) not in sys.path:
    sys.path.insert(0, str(SRC))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from codenavi_tutor_index import ingest_lease  # noqa: E402
from codenavi_tutor_index import ingest_queue as iq  # noqa: E402


class _FakeCursor:
    def __init__(self, conn: "_FakeConn") -> None:
        self._conn = conn
        self._rows: list[tuple] = []

    def __enter__(self) -> "_FakeCursor":
        return self

    def __exit__(self, *_exc) -> bool:
        return False

    def execute(self, sql: str, params=None) -> None:
        normalized = " ".join(str(sql).split())
        self._conn.statements.append((normalized, params))
        self._rows = list(self._conn.script(normalized, params))

    def fetchone(self):
        return self._rows.pop(0) if self._rows else None

    def fetchall(self):
        rows, self._rows = self._rows, []
        return rows


class _FakeConn:
    """Recording psycopg-shaped connection with scripted statement results."""

    autocommit = True

    def __init__(self, script=None) -> None:
        self.statements: list[tuple[str, object]] = []
        self.script = script or (lambda _sql, _params: [])

    @contextmanager
    def transaction(self):
        yield

    def cursor(self) -> _FakeCursor:
        return _FakeCursor(self)

    def executed(self, needle: str) -> list[tuple[str, object]]:
        return [(sql, params) for sql, params in self.statements if needle in sql]


_CLAIMED_ROW = (
    7, "tc83-allowed-example", 1, "chunk-hash", "worked_public_example", "vi",
    "codenavi-public", "public", "algorithm", "owner", "CC-BY-4.0", "attribution",
    "approver", "2027-12-31T23:59:59+00:00", {"sourceType": "worked_public_example"}, 2,
)


def _queue_script(sql: str, _params):
    if "status = 'retired'" in sql:
        return []
    if "FROM tutor.embedding_queue" in sql:
        return [_CLAIMED_ROW]
    if "SET status = 'claimed'" in sql:
        return [(2,)]
    if "SET status = 'pending'" in sql:
        return [(7,)]
    if "SET status = 'embedded'" in sql:
        return [("tc83-allowed-example", 1, "chunk-hash")]
    return []


class QueueLeaseContractTests(unittest.TestCase):
    def test_a_failing_embed_releases_the_claim_instead_of_wedging_it(self):
        conn = _FakeConn(_queue_script)

        def explode(_payload):
            raise RuntimeError("embedder down")

        with self.assertRaises(RuntimeError):
            iq.consume_next_for_embedding(conn, "worker-a", explode)
        releases = conn.executed("SET status = 'pending'")
        self.assertEqual(len(releases), 1, f"a failed embed must release the claim: {conn.statements}")
        self.assertEqual(releases[0][1], (7, "worker-a", "worker-a"))
        self.assertEqual(conn.executed("INSERT INTO tutor.embedding_results"), [])

    def test_claim_retires_exhausted_rows_then_reclaims_an_expired_lease(self):
        conn = _FakeConn(_queue_script)
        claimed = iq.claim_next_for_embedding(conn, "worker-b")
        self.assertIsNotNone(claimed)
        self.assertEqual(claimed["attempts"], 2)
        statements = [sql for sql, _ in conn.statements]
        self.assertIn("status = 'retired'", statements[0], "exhausted claims must be retired before selecting")
        claim_sql, claim_params = conn.executed("FROM tutor.embedding_queue")[0]
        self.assertIn("status = 'claimed'", claim_sql)
        self.assertIn("claimed_at <= now() - make_interval", claim_sql)
        self.assertIn("attempts <", claim_sql)
        self.assertIn("FOR UPDATE SKIP LOCKED", claim_sql)
        self.assertEqual(claim_params, (ingest_lease.max_attempts(), ingest_lease.lease_seconds()))

    def test_ack_requires_the_live_owner_of_the_claim(self):
        conn = _FakeConn(lambda sql, _params: [] if "SET status = 'embedded'" in sql else _queue_script(sql, _params))
        self.assertFalse(iq.ack_embedding(conn, 7, {"vector": []}, worker_id="worker-stale"))
        ack_sql, ack_params = conn.executed("SET status = 'embedded'")[0]
        self.assertIn("claimed_by", ack_sql)
        self.assertIn("claimed_at > now() - make_interval", ack_sql)
        self.assertEqual(ack_params, (7, "worker-stale", "worker-stale", ingest_lease.lease_seconds()))
        self.assertEqual(conn.executed("INSERT INTO tutor.embedding_results"), [])

    def test_ack_of_a_live_owner_records_the_result(self):
        conn = _FakeConn(_queue_script)
        self.assertTrue(iq.ack_embedding(conn, 7, {"vector": [1]}, worker_id="worker-live"))
        self.assertEqual(len(conn.executed("INSERT INTO tutor.embedding_results")), 1)


def _docker_available() -> bool:
    docker = shutil.which("docker")
    if not docker:
        return False
    try:
        probe = subprocess.run([docker, "info", "--format", "{{.ServerVersion}}"],
                               capture_output=True, text=True, timeout=8)
    except (OSError, subprocess.SubprocessError):
        return False
    return probe.returncode == 0


PG_AVAILABLE = _docker_available()


@unittest.skipUnless(PG_AVAILABLE, "Docker daemon with the pinned PostgreSQL 17 image is unavailable")
class QueueLeasePostgres17Tests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import pg_harness

        cls.pg = pg_harness.ThrowawayPostgres17().start()
        fixture = pg_harness.read_fixture("synthetic-sources.json")
        from codenavi_tutor_index import projection

        cls.now = projection.parse_iso8601_utc(fixture["clockNowIso"])
        cls.source = next(s for s in fixture["sources"] if s["sourceId"] == "tc83-allowed-example")

    @classmethod
    def tearDownClass(cls):
        cls.pg.stop()

    def setUp(self):
        self.conn = self.pg.connect()
        iq.ensure_queue_schema(self.conn)
        with self.conn.cursor() as cur:
            cur.execute("DELETE FROM tutor.embedding_results")
            cur.execute("DELETE FROM tutor.embedding_queue")

    def tearDown(self):
        with self.conn.cursor() as cur:
            cur.execute("DELETE FROM tutor.embedding_results")
            cur.execute("DELETE FROM tutor.embedding_queue")
        self.conn.close()

    def _enqueue(self):
        outcome = iq.enqueue_approved_projection(self.conn, self.source, self.now)
        self.assertTrue(outcome["accepted"], outcome)
        self.assertEqual(outcome["inserted"], 1, outcome)
        return int(outcome["rowId"])

    def _rewind_lease(self, row_id: int, seconds: int = 3600) -> None:
        with self.conn.cursor() as cur:
            cur.execute(
                "UPDATE tutor.embedding_queue SET claimed_at = now() - make_interval(secs => %s) WHERE id = %s",
                (seconds, int(row_id)),
            )

    def test_abandoned_claim_is_reclaimed_and_only_the_live_owner_may_ack(self):
        row_id = self._enqueue()
        first = iq.claim_next_for_embedding(self.conn, "worker-a")
        self.assertIsNotNone(first, "a pending row must be claimable")
        self.assertEqual(first["rowId"], row_id)
        self.assertEqual(first["attempts"], 1)
        self.assertIsNone(iq.claim_next_for_embedding(self.conn, "worker-b"),
                          "a live lease must not be handed to another worker")

        # Simulate a dead worker: its lease start is far in the past.
        self._rewind_lease(row_id)
        second = iq.claim_next_for_embedding(self.conn, "worker-b")
        self.assertIsNotNone(second, "an expired lease must be reclaimable")
        self.assertEqual((second["rowId"], second["attempts"]), (row_id, 2))

        self.assertFalse(iq.ack_embedding(self.conn, row_id, {"vector": [1]}, worker_id="worker-a"),
                         "the worker that lost its lease must not finalize the row")
        self.assertTrue(iq.ack_embedding(self.conn, row_id, {"vector": [1]}, worker_id="worker-b"))
        counts = iq.queue_counts(self.conn)
        self.assertEqual((counts["claimed"], counts["embedded"]), (0, 1), counts)

    def test_exhausted_claim_is_retired_not_wedged(self):
        row_id = self._enqueue()
        first = iq.claim_next_for_embedding(self.conn, "worker-a")
        self.assertEqual(first["attempts"], 1)
        with self.conn.cursor() as cur:
            cur.execute("UPDATE tutor.embedding_queue SET attempts = %s WHERE id = %s",
                        (ingest_lease.max_attempts(), row_id))
        self._rewind_lease(row_id)
        self.assertIsNone(iq.claim_next_for_embedding(self.conn, "worker-b"),
                          "a spent attempt budget must not be handed out again")
        counts = iq.queue_counts(self.conn)
        self.assertEqual((counts["claimed"], counts["retired"]), (0, 1), counts)

    def test_released_claim_stays_claimable_without_losing_its_attempt(self):
        row_id = self._enqueue()
        claimed = iq.claim_next_for_embedding(self.conn, "worker-a")
        self.assertTrue(iq.release_claim(self.conn, row_id, "worker-a"))
        self.assertFalse(iq.release_claim(self.conn, row_id, "worker-c"),
                         "only the claimer may release its own row")
        again = iq.claim_next_for_embedding(self.conn, "worker-b")
        self.assertIsNotNone(again)
        self.assertEqual((again["rowId"], again["attempts"]), (row_id, 2), "release must keep the charged attempt")


if __name__ == "__main__":
    unittest.main()
