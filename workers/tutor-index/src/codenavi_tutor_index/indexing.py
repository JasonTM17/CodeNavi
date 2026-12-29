"""Phase 85 Blue/Green versioned index + independent tombstone store on PostgreSQL 17.

- psycopg is imported LAZILY inside connection helpers only (pure Python tests do not
  need psycopg). A docker-exec psql fallback helper is also provided.
- Never logs or raises connection strings containing passwords.
- Tombstone store is schema-qualified and independent of index_snapshots (no FK).
- Serving is fail-closed: tombstone store errors raise TombstoneStoreUnavailable;
  after restore/PITR rollback, read gate stays CLOSED until journal replay succeeds.
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import Any, Callable, Mapping, Protocol

from .retrieval import extract_exact_tokens, fold_vietnamese

SCHEMA_DDL = [
    "CREATE SCHEMA IF NOT EXISTS platform",
    "CREATE SCHEMA IF NOT EXISTS tutor",
    "CREATE EXTENSION IF NOT EXISTS unaccent",
    "CREATE EXTENSION IF NOT EXISTS pg_trgm",
    """
    CREATE OR REPLACE FUNCTION platform.immutable_unaccent(text)
    RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT AS
    $$ SELECT public.unaccent('public.unaccent'::regdictionary, $1) $$
    """,
    """
    CREATE TABLE tutor.index_snapshots (
        snapshot_id text PRIMARY KEY,
        revision bigint NOT NULL,
        model_version text NOT NULL,
        embedding_dim integer,
        chunk_count integer NOT NULL DEFAULT 0,
        checksum text NOT NULL DEFAULT '',
        status text NOT NULL CHECK (status IN ('staging', 'active', 'retired')),
        created_at timestamptz NOT NULL DEFAULT now(),
        activated_at timestamptz,
        expected_chunk_count integer,
        expected_checksum text
    )
    """,
    "CREATE UNIQUE INDEX tutor_index_snapshots_one_active ON tutor.index_snapshots (status) WHERE status = 'active'",
    """
    CREATE TABLE tutor.chunks (
        snapshot_id text NOT NULL REFERENCES tutor.index_snapshots(snapshot_id) ON DELETE CASCADE,
        chunk_id text NOT NULL,
        source_id text NOT NULL,
        revision bigint NOT NULL,
        domain_id text NOT NULL,
        acl_scope text NOT NULL,
        revocation_epoch bigint NOT NULL,
        start_pos integer NOT NULL,
        end_pos integer NOT NULL,
        content_norm text NOT NULL,
        content_folded text GENERATED ALWAYS AS (platform.immutable_unaccent(content_norm)) STORED,
        text_hash text NOT NULL,
        exact_tokens text[] NOT NULL DEFAULT '{}',
        not_hidden boolean NOT NULL DEFAULT TRUE,
        pillar text NOT NULL DEFAULT 'general',
        tsv_diacritic tsvector GENERATED ALWAYS AS (to_tsvector('simple'::regconfig, content_norm)) STORED,
        tsv_folded tsvector GENERATED ALWAYS AS (to_tsvector('simple'::regconfig, platform.immutable_unaccent(content_norm))) STORED,
        PRIMARY KEY (snapshot_id, chunk_id)
    )
    """,
    "CREATE INDEX tutor_chunks_tsv_diacritic_gin ON tutor.chunks USING gin (tsv_diacritic)",
    "CREATE INDEX tutor_chunks_tsv_folded_gin ON tutor.chunks USING gin (tsv_folded)",
    "CREATE INDEX tutor_chunks_exact_tokens_gin ON tutor.chunks USING gin (exact_tokens)",
    "CREATE INDEX tutor_chunks_content_folded_trgm_gin ON tutor.chunks USING gin (content_folded gin_trgm_ops)",
    "CREATE INDEX tutor_chunks_snapshot_acl_idx ON tutor.chunks (snapshot_id, domain_id, acl_scope)",
    """
    CREATE TABLE tutor.tombstones (
        tombstone_id bigserial PRIMARY KEY,
        source_id text NOT NULL,
        revision bigint NOT NULL,
        revocation_epoch bigint NOT NULL,
        reason text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT tutor_tombstones_source_rev_key UNIQUE (source_id, revision)
    )
    """,
]


def _redact(message: str) -> str:
    import re

    return re.sub(r"(password=)[^\s']+", r"\1<redacted>", str(message))


class TombstoneStoreUnavailable(RuntimeError):
    pass


class SnapshotVerificationError(RuntimeError):
    pass


class ReadGateClosedError(RuntimeError):
    pass


class Gate1ContextError(RuntimeError):
    pass


def connect_psycopg(host: str, port: int, dbname: str, user: str, password: str, autocommit: bool = True, connect_timeout: int = 5):
    import os
    import psycopg  # lazy import by design

    is_loopback = host in ("127.0.0.1", "localhost", "::1")
    sslmode = os.environ.get("CODENAVI_PG_SSLMODE") or ("disable" if is_loopback else "verify-full")
    return psycopg.connect(
        host=host,
        port=port,
        dbname=dbname,
        user=user,
        password=password,
        autocommit=autocommit,
        connect_timeout=connect_timeout,
        sslmode=sslmode,
    )


def psql_exec_docker(container_id: str, sql: str, dbname: str = "postgres") -> str:
    """Fallback SQL runner using stdlib subprocess (no psycopg needed)."""
    proc = subprocess.run(
        ["docker", "exec", "-i", container_id, "psql", "-U", "postgres", "-d", dbname, "-v", "ON_ERROR_STOP=1", "-At", "-c", sql],
        capture_output=True,
        text=True,
        timeout=60,
    )
    if proc.returncode != 0:
        raise RuntimeError(_redact(proc.stderr))
    return proc.stdout.strip()


class BlueGreenIndexManager:
    def __init__(self, conn_factory: Callable[[bool], Any]):
        """conn_factory(autocommit: bool) -> new DB-API/psycopg connection."""
        self.conn_factory = conn_factory

    def initialize_schema(self, reset: bool = True) -> None:
        with self.conn_factory(True) as conn:
            with conn.cursor() as cur:
                if reset:
                    cur.execute("DROP SCHEMA IF EXISTS tutor CASCADE")
                    cur.execute("DROP SCHEMA IF EXISTS platform CASCADE")
                for stmt in SCHEMA_DDL:
                    cur.execute(stmt)

    def create_staging_snapshot(
        self,
        snapshot_id: str,
        revision: int,
        chunks: list[dict[str, Any]],
        checksum: str,
        model_version: str = "keyword-baseline-v1",
        embedding_dim: int | None = None,
    ) -> None:
        with self.conn_factory(True) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO tutor.index_snapshots
                        (snapshot_id, revision, model_version, embedding_dim, chunk_count, checksum,
                         status, expected_chunk_count, expected_checksum)
                    VALUES (%s, %s, %s, %s, 0, '', 'staging', %s, %s)
                    """,
                    (snapshot_id, revision, model_version, embedding_dim, len(chunks), checksum),
                )

    def load_chunks_batches(
        self,
        snapshot_id: str,
        chunks: list[dict[str, Any]],
        batch_size: int = 10,
        stop_after_batches: int | None = None,
    ) -> dict[str, Any]:
        batches = [chunks[i : i + batch_size] for i in range(0, len(chunks), batch_size)]
        written = 0
        batches_written = 0
        stopped_early = False
        for b_idx, batch in enumerate(batches):
            if stop_after_batches is not None and b_idx >= stop_after_batches:
                stopped_early = True
                break
            with self.conn_factory(False) as conn:
                with conn.cursor() as cur:
                    for ch in batch:
                        cur.execute(
                            """
                            INSERT INTO tutor.chunks
                                (snapshot_id, chunk_id, source_id, revision, domain_id, acl_scope,
                                 revocation_epoch, start_pos, end_pos, content_norm, text_hash,
                                 exact_tokens, not_hidden, pillar)
                            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                            """,
                            (
                                snapshot_id,
                                ch["chunk_id"],
                                ch["source_id"],
                                ch["revision"],
                                ch["domain_id"],
                                ch["acl_scope"],
                                ch["revocation_epoch"],
                                ch["start"],
                                ch["end"],
                                ch["content_norm"],
                                ch["text_hash"],
                                extract_exact_tokens(ch["content_norm"]),
                                bool(ch.get("not_hidden", True)),
                                ch.get("pillar", "general"),
                            ),
                        )
                    cur.execute(
                        "UPDATE tutor.index_snapshots SET chunk_count = chunk_count + %s, checksum = '' WHERE snapshot_id = %s",
                        (len(batch), snapshot_id),
                    )
                conn.commit()
            batches_written += 1
            written += len(batch)
        return {"batchesTotal": len(batches), "batchesWritten": batches_written, "chunksWritten": written, "stoppedEarly": stopped_early}

    def _actual_count_and_checksum(self, cur, snapshot_id: str) -> tuple[int, str]:
        import hashlib

        cur.execute(
            "SELECT chunk_id, text_hash FROM tutor.chunks WHERE snapshot_id = %s ORDER BY chunk_id",
            (snapshot_id,),
        )
        rows = cur.fetchall()
        payload = "\n".join(f"{r[0]}:{r[1]}" for r in rows)
        return len(rows), hashlib.sha256(payload.encode("utf-8")).hexdigest()

    def verify_snapshot(self, snapshot_id: str) -> dict[str, Any]:
        with self.conn_factory(True) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT status, expected_chunk_count, expected_checksum FROM tutor.index_snapshots WHERE snapshot_id = %s",
                    (snapshot_id,),
                )
                row = cur.fetchone()
                if row is None:
                    raise SnapshotVerificationError(f"unknown snapshot {snapshot_id}")
                actual_count, actual_checksum = self._actual_count_and_checksum(cur, snapshot_id)
                ok = row[1] is not None and actual_count == row[1] and actual_checksum == row[2]
                return {
                    "snapshotId": snapshot_id,
                    "status": row[0],
                    "expectedCount": row[1],
                    "actualCount": actual_count,
                    "expectedChecksum": row[2],
                    "actualChecksum": actual_checksum,
                    "checksumMatches": actual_checksum == row[2],
                    "verified": ok,
                }

    def activate_snapshot(self, snapshot_id: str) -> dict[str, Any]:
        with self.conn_factory(False) as conn:
            try:
                with conn.cursor() as cur:
                    cur.execute(
                        "SELECT status, expected_chunk_count, expected_checksum FROM tutor.index_snapshots WHERE snapshot_id = %s FOR UPDATE",
                        (snapshot_id,),
                    )
                    row = cur.fetchone()
                    if row is None or row[0] != "staging":
                        raise SnapshotVerificationError("snapshot is not in staging status")
                    actual_count, actual_checksum = self._actual_count_and_checksum(cur, snapshot_id)
                    if actual_count != row[1] or actual_checksum != row[2]:
                        raise SnapshotVerificationError(
                            f"verification failed: actual_count={actual_count} expected={row[1]}, checksum_match={actual_checksum == row[2]}"
                        )
                    cur.execute("UPDATE tutor.index_snapshots SET status = 'retired' WHERE status = 'active'")
                    cur.execute(
                        "UPDATE tutor.index_snapshots SET status = 'active', activated_at = now(), chunk_count = %s, checksum = %s WHERE snapshot_id = %s",
                        (actual_count, actual_checksum, snapshot_id),
                    )
                conn.commit()
            except Exception:
                conn.rollback()
                raise
        return self.active_snapshot()

    def active_snapshot(self) -> dict[str, Any] | None:
        with self.conn_factory(True) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT snapshot_id, revision, status, chunk_count, checksum, activated_at FROM tutor.index_snapshots WHERE status = 'active'"
                )
                rows = cur.fetchall()
                if not rows:
                    return None
                r = rows[0]
                return {
                    "snapshotId": r[0],
                    "revision": r[1],
                    "status": r[2],
                    "chunkCount": r[3],
                    "checksum": r[4],
                    "activatedAt": r[5].isoformat() if r[5] else None,
                }

    def rollback_pointer_atomic(self, target_snapshot_id: str) -> None:
        """Two-step status swap inside ONE transaction (partial unique index is non-deferrable).

        Concurrent sessions never observe 0 or 2 active rows: they see the old active
        snapshot before commit and the new active snapshot after commit.
        """
        with self.conn_factory(False) as conn:
            try:
                with conn.cursor() as cur:
                    cur.execute("SELECT expected_chunk_count FROM tutor.index_snapshots WHERE snapshot_id = %s", (target_snapshot_id,))
                    row = cur.fetchone()
                    if row is None:
                        raise SnapshotVerificationError("rollback target missing")
                    actual_count, _ = self._actual_count_and_checksum(cur, target_snapshot_id)
                    if row[0] is None or actual_count != row[0]:
                        raise SnapshotVerificationError("rollback target incomplete")
                    cur.execute("SELECT snapshot_id FROM tutor.index_snapshots WHERE status = 'active' FOR UPDATE")
                    cur.execute("UPDATE tutor.index_snapshots SET status = 'retired' WHERE status = 'active'")
                    cur.execute("UPDATE tutor.index_snapshots SET status = 'active', activated_at = now() WHERE snapshot_id = %s", (target_snapshot_id,))
                conn.commit()
            except Exception:
                conn.rollback()
                raise


class TombstoneStore(Protocol):
    def add_tombstone(self, source_id: str, revision: int, revocation_epoch: int, reason: str) -> None: ...
    def list_tombstones(self) -> list[dict[str, Any]]: ...
    def max_revoked_revision(self, source_id: str) -> int: ...
    def ping(self) -> bool: ...


class PostgresTombstoneStore:
    def __init__(self, conn_factory: Callable[[bool], Any]):
        self.conn_factory = conn_factory

    def ping(self) -> bool:
        with self.conn_factory(True) as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT count(*) FROM tutor.tombstones")
                cur.fetchone()
        return True

    def add_tombstone(self, source_id: str, revision: int, revocation_epoch: int, reason: str) -> None:
        with self.conn_factory(False) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO tutor.tombstones (source_id, revision, revocation_epoch, reason)
                    VALUES (%s, %s, %s, %s)
                    ON CONFLICT (source_id, revision) DO NOTHING
                    """,
                    (source_id, int(revision), int(revocation_epoch), reason),
                )
            conn.commit()

    def list_tombstones(self) -> list[dict[str, Any]]:
        with self.conn_factory(True) as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT source_id, revision, revocation_epoch, reason FROM tutor.tombstones ORDER BY tombstone_id")
                return [
                    {"sourceId": r[0], "revision": r[1], "revocationEpoch": r[2], "reason": r[3]}
                    for r in cur.fetchall()
                ]

    def max_revoked_revision(self, source_id: str) -> int:
        with self.conn_factory(True) as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT COALESCE(MAX(revision), 0) FROM tutor.tombstones WHERE source_id = %s", (source_id,))
                return int(cur.fetchone()[0])


class InMemoryTombstoneStore:
    def __init__(self) -> None:
        self.rows: dict[tuple[str, int], dict[str, Any]] = {}

    def ping(self) -> bool:
        return True

    def add_tombstone(self, source_id: str, revision: int, revocation_epoch: int, reason: str) -> None:
        self.rows[(source_id, int(revision))] = {
            "sourceId": source_id,
            "revision": int(revision),
            "revocationEpoch": int(revocation_epoch),
            "reason": reason,
        }

    def list_tombstones(self) -> list[dict[str, Any]]:
        return sorted(self.rows.values(), key=lambda r: (r["sourceId"], r["revision"]))

    def max_revoked_revision(self, source_id: str) -> int:
        revs = [r["revision"] for (sid, _), r in self.rows.items() if sid == source_id]
        return max(revs) if revs else 0


class FaultInjectingTombstoneStore:
    def __init__(self, inner: TombstoneStore, fail: bool = False):
        self.inner = inner
        self.fail = fail

    def _check(self) -> None:
        if self.fail:
            raise ConnectionError("simulated tombstone store connection loss")

    def ping(self) -> bool:
        self._check()
        return self.inner.ping()

    def add_tombstone(self, source_id: str, revision: int, revocation_epoch: int, reason: str) -> None:
        self._check()
        self.inner.add_tombstone(source_id, revision, revocation_epoch, reason)

    def list_tombstones(self) -> list[dict[str, Any]]:
        self._check()
        return self.inner.list_tombstones()

    def max_revoked_revision(self, source_id: str) -> int:
        self._check()
        return self.inner.max_revoked_revision(source_id)


def is_chunk_revoked_by_rows(source_id: str, revision: int, tombstones: list[dict[str, Any]]) -> bool:
    # A source withdrawal recorded at revision R revokes all revisions <= R of source_id.
    return any(t["sourceId"] == source_id and int(t["revision"]) >= int(revision) for t in tombstones)


def validate_gate1(filter_ctx: Mapping[str, Any] | None) -> dict[str, Any]:
    if filter_ctx is None:
        raise Gate1ContextError("missing Gate 1 context")
    required = ("domainId", "aclScope", "revocationEpoch", "notHidden")
    if any(k not in filter_ctx or filter_ctx[k] is None for k in required):
        raise Gate1ContextError("missing Gate 1 dimension")
    return {
        "domainId": str(filter_ctx["domainId"]),
        "aclScope": str(filter_ctx["aclScope"]),
        "revocationEpoch": int(filter_ctx["revocationEpoch"]),
        "notHidden": bool(filter_ctx["notHidden"]),
    }


class FailClosedServingService:
    """Active-snapshot serving with Gate 1 SQL filter, Gate 2 pre-prompt verification,
    revocationEpoch-scoped hot cache, and durable tombstone journal restore."""

    def __init__(
        self,
        conn_factory: Callable[[bool], Any],
        tombstone_store: TombstoneStore,
        journal_path: str,
        read_gate_open: bool = False,
    ):
        self.conn_factory = conn_factory
        self.tombstone_store = tombstone_store
        self.journal_path = Path(journal_path)
        self.read_gate_open = read_gate_open
        self.cache: dict[tuple[Any, ...], list[dict[str, Any]]] = {}
        self.local_epoch = 0
        self.model_adapter_calls = 0
        self._source_watermarks: dict[str, int] = {}

    # --- durable tombstone journal ---
    def _append_journal(self, entry: dict[str, Any]) -> None:
        self.journal_path.parent.mkdir(parents=True, exist_ok=True)
        with self.journal_path.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(entry, ensure_ascii=False, sort_keys=True) + "\n")
            fh.flush()

    def revoke(self, source_id: str, revision: int, reason: str = "source-withdrawn", revocation_epoch: int = 1) -> None:
        # Persist tombstone in independent store, then append external journal, then bump epoch/cache.
        self.tombstone_store.add_tombstone(source_id, int(revision), int(revocation_epoch), reason)
        self._append_journal({"type": "tombstone", "sourceId": source_id, "revision": int(revision), "revocationEpoch": int(revocation_epoch), "reason": reason})
        self._source_watermarks[source_id] = max(self._source_watermarks.get(source_id, 0), int(revision))
        self.local_epoch = max(self.local_epoch, int(revocation_epoch))
        # Invalidate hot cache entries for the revoked source immediately; epoch-keyed lookup
        # also prevents stale entries from ever matching new epochs.
        self.cache = {
            k: v for k, v in self.cache.items()
            if not any(ch["source_id"] == source_id for ch in v)
        }

    def restore_serving(self) -> bool:
        """Close read gate, replay ALL external journal tombstones into store, then open gate."""
        self.read_gate_open = False
        self.cache.clear()
        if not self.journal_path.exists():
            return False  # Read gate stays CLOSED if journal is unavailable.
        try:
            lines = self.journal_path.read_text(encoding="utf-8").splitlines()
            count = 0
            for line in lines:
                if not line.strip():
                    continue
                entry = json.loads(line)
                if entry.get("type") == "tombstone":
                    self.tombstone_store.add_tombstone(entry["sourceId"], entry["revision"], entry["revocationEpoch"], entry.get("reason", "replay"))
                    self._source_watermarks[entry["sourceId"]] = max(
                        self._source_watermarks.get(entry["sourceId"], 0), int(entry["revision"])
                    )
                    count += 1
            # Verify store is reachable and contains replayed tombstones before opening gate.
            self.tombstone_store.ping()
            self.read_gate_open = True
            return True
        except Exception:
            self.read_gate_open = False
            return False

    def _require_open_and_tombstones(self) -> list[dict[str, Any]]:
        if not self.read_gate_open:
            raise ReadGateClosedError("read gate is closed")
        try:
            return self.tombstone_store.list_tombstones()
        except Exception as exc:
            raise TombstoneStoreUnavailable(_redact(str(exc))) from None

    def retrieve(
        self,
        query_text: str,
        filter_ctx: Mapping[str, Any] | None,
        limit: int = 5,
        use_cache: bool = True,
    ) -> dict[str, Any]:
        g1 = validate_gate1(filter_ctx)
        tombstones = self._require_open_and_tombstones()  # fail-closed before cache!

        cache_key = (query_text, g1["domainId"], g1["aclScope"], g1["revocationEpoch"], self.local_epoch, g1["notHidden"])
        if use_cache and cache_key in self.cache:
            cached = [c for c in self.cache[cache_key] if not is_chunk_revoked_by_rows(c["source_id"], c["revision"], tombstones)]
            return {"results": cached[:limit], "fromCache": True, "readGateOpen": True}

        with self.conn_factory(True) as conn:
            with conn.cursor() as cur:
                # Gate 1 enforced inside SQL before ranking/scoring: (domainId, aclScope, revocationEpoch, notHidden).
                cur.execute(
                    """
                    SELECT c.chunk_id, c.source_id, c.revision, c.domain_id, c.acl_scope,
                           c.revocation_epoch, c.start_pos, c.end_pos, c.content_norm, c.pillar
                    FROM tutor.chunks c
                    WHERE c.snapshot_id = (SELECT snapshot_id FROM tutor.index_snapshots WHERE status = 'active')
                      AND c.domain_id = %s AND c.acl_scope = %s AND c.revocation_epoch <= %s AND c.not_hidden = %s
                    """,
                    (g1["domainId"], g1["aclScope"], g1["revocationEpoch"], g1["notHidden"]),
                )
                cols = [d.name for d in cur.description]
                rows = [dict(zip(cols, r)) for r in cur.fetchall()]

        # Map SQL row names to manifest field names for shared retriever/citation helpers.
        candidates = [
            {
                "chunk_id": r["chunk_id"],
                "source_id": r["source_id"],
                "revision": r["revision"],
                "domain_id": r["domain_id"],
                "acl_scope": r["acl_scope"],
                "revocation_epoch": r["revocation_epoch"],
                "start": r["start_pos"],
                "end": r["end_pos"],
                "content_norm": r["content_norm"],
                "pillar": r["pillar"],
                "not_hidden": True,
            }
            for r in rows
            if not is_chunk_revoked_by_rows(r["source_id"], r["revision"], tombstones)
        ]
        from .retrieval import KeywordIndex

        scored = KeywordIndex(candidates).rank(query_text, filter_ctx=None, top_k=limit)
        by_id = {c["chunk_id"]: c for c in candidates}
        final = [by_id[s["chunk_id"]] for s in scored]
        if use_cache:
            self.cache[cache_key] = list(final)
        return {"results": final, "fromCache": False, "readGateOpen": True}

    def pre_prompt_verify(self, candidate_chunks: list[dict[str, Any]], filter_ctx: Mapping[str, Any]) -> list[dict[str, Any]]:
        """Gate 2: re-check tombstones + ACL + policy context on every candidate before prompt."""
        try:
            tombstones = self.tombstone_store.list_tombstones()
        except Exception as exc:
            raise TombstoneStoreUnavailable(_redact(str(exc))) from None
        g1 = validate_gate1(filter_ctx)
        return [
            ch for ch in candidate_chunks
            if ch.get("acl_scope") == g1["aclScope"]
            and ch.get("domain_id") == g1["domainId"]
            and ch.get("not_hidden", True) == g1["notHidden"]
            and int(ch.get("revocation_epoch", 0)) <= g1["revocationEpoch"]
            and not is_chunk_revoked_by_rows(ch["source_id"], ch["revision"], tombstones)
        ]

    def apply_source_event(self, event: Mapping[str, Any]) -> dict[str, Any]:
        """Version-monotonic publish/replace/revoke handler. Revocation beats older publish."""
        etype = event["type"]
        sid = event["sourceId"]
        rev = int(event["revision"])
        try:
            max_revoked = self.tombstone_store.max_revoked_revision(sid)
            _ = self.tombstone_store.ping()
        except Exception as exc:
            raise TombstoneStoreUnavailable(_redact(str(exc))) from None

        if etype == "revoke":
            self.revoke(sid, rev, event.get("reason", "event-revoke"), int(event.get("revocationEpoch", self.local_epoch + 1)))
            return {"applied": True, "type": "revoke", "revision": rev}

        if etype not in ("publish", "replace"):
            return {"applied": False, "reason": "unknown-event-type"}

        last_wm = max(self._source_watermarks.get(sid, 0), max_revoked)
        if rev <= max_revoked:
            return {"applied": False, "reason": "stale-older-than-revocation", "revision": rev, "tombstoneWatermark": max_revoked}
        if rev < last_wm and etype == "publish":
            return {"applied": False, "reason": "stale-lower-revision", "revision": rev, "watermark": last_wm}

        self._source_watermarks[sid] = max(last_wm, rev)
        return {"applied": True, "type": etype, "revision": rev, "watermark": self._source_watermarks[sid]}


SQL_DEFAULT_WEIGHTS = {
    "foldedTsRankWeight": 1.0,
    "diacriticTsRankWeight": 0.6,
    "exactTokenWeight": 3.0,
    "trigramWeight": 1.0,
}


def _or_tsquery_expr(tokens: list[str]) -> str:
    clean = [t for t in tokens if t and t.replace("_", "").isalnum()]
    return " | ".join(clean)


def search_keyword_sql(
    conn_factory: Callable[[bool], Any],
    query_text: str,
    gate1_ctx: Mapping[str, Any] | None = None,
    top_k: int = 5,
    config: Mapping[str, Any] | None = None,
    conn: Any = None,
) -> list[dict[str, Any]]:
    """Real PostgreSQL 17 keyword hybrid query over tsv_diacritic, tsv_folded,
    exact_tokens GIN and pg_trgm content_folded similarity.

    Uses OR-disjunction `to_tsquery('simple', ...)` on folded and diacritic lexemes so
    partial matches are scored and ranked by ts_rank_cd rather than requiring every
    prose word to appear (plainto_tsquery AND semantics lose recall on Vietnamese
    natural questions). Exact technical tokens keep exact syntax via exact_tokens[].
    """
    from .retrieval import diacritic_word_tokens, folded_word_tokens

    cfg = dict(SQL_DEFAULT_WEIGHTS)
    cfg.update((config or {}).get("sqlWeights", config or {}))
    # Only apply weight keys if present (avoid pulling unrelated keys when dict is full config).
    cfg = {k: float((config or {}).get(k, SQL_DEFAULT_WEIGHTS[k])) for k in SQL_DEFAULT_WEIGHTS}

    exact_arr = extract_exact_tokens(query_text)
    f_or = _or_tsquery_expr(folded_word_tokens(query_text))
    d_tokens = diacritic_word_tokens(query_text)
    d_or = _or_tsquery_expr(d_tokens) if any(fold_vietnamese(t) != t for t in d_tokens) else ""

    params: dict[str, Any] = {
        "q": query_text,
        "f_or": f_or if f_or else "zzz_nothing_token",
        "has_diac": bool(d_or),
        "d_or": d_or if d_or else "zzz_nothing_token",
        "exact": exact_arr,
        "w_f": cfg["foldedTsRankWeight"],
        "w_d": cfg["diacriticTsRankWeight"],
        "w_ex": cfg["exactTokenWeight"],
        "w_tr": cfg["trigramWeight"],
        "lim": int(top_k),
    }
    where = [
        "c.snapshot_id = (SELECT snapshot_id FROM tutor.index_snapshots WHERE status = 'active')",
        """(
            (%(f_or)s <> 'zzz_nothing_token' AND c.tsv_folded @@ to_tsquery('simple', %(f_or)s))
            OR (%(has_diac)s AND c.tsv_diacritic @@ to_tsquery('simple', %(d_or)s))
            OR c.exact_tokens && %(exact)s::text[]
            OR similarity(c.content_folded, platform.immutable_unaccent(%(q)s)) > 0.08
        )""",
    ]
    if gate1_ctx is not None:
        g1 = validate_gate1(gate1_ctx)
        where.extend(["c.domain_id = %(domain)s", "c.acl_scope = %(acl)s", "c.revocation_epoch <= %(epoch)s", "c.not_hidden = %(not_hidden)s"])
        params.update({"domain": g1["domainId"], "acl": g1["aclScope"], "epoch": g1["revocationEpoch"], "not_hidden": g1["notHidden"]})

    sql = f"""
        SELECT c.chunk_id, c.source_id, c.revision, (
            %(w_d)s * CASE WHEN %(has_diac)s THEN ts_rank_cd(c.tsv_diacritic, to_tsquery('simple', %(d_or)s)) ELSE 0 END +
            %(w_f)s * CASE WHEN %(f_or)s <> 'zzz_nothing_token' THEN ts_rank_cd(c.tsv_folded, to_tsquery('simple', %(f_or)s)) ELSE 0 END +
            %(w_ex)s * (SELECT count(*) FROM unnest(c.exact_tokens) t WHERE t = ANY(%(exact)s::text[])) +
            %(w_tr)s * similarity(c.content_folded, platform.immutable_unaccent(%(q)s))
        ) AS score
        FROM tutor.chunks c
        WHERE {' AND '.join(where)}
        ORDER BY score DESC, c.chunk_id ASC
        LIMIT %(lim)s
    """

    def _run(c):
        with c.cursor() as cur:
            cur.execute(sql, params)
            return [{"chunk_id": r[0], "source_id": r[1], "revision": r[2], "score": float(r[3])} for r in cur.fetchall()]

    if conn is not None:
        return _run(conn)
    with conn_factory(True) as c:
        return _run(c)
