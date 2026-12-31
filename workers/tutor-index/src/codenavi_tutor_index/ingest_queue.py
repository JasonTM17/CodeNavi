"""Phase 83 durable PostgreSQL 17 embedding queue behind the allowlist projection.

- The exported row payload is built ONLY from
  ``projection.extract_allowed_projection`` (exact allowlist fields per approved
  source type plus provenance), never from a copied manifest plus blacklist.
- License allowlist, attribution, reviewer, strict expiry (``now == expiresAt``
  is rejected) and revocation (``revoked`` / ``publishState == 'revoked'``) are
  checked BEFORE any SQL statement runs; rejected sources insert 0 rows.
- ``tutor.embedding_queue`` is a real durable table with idempotency key
  ``(source_id, revision, chunk_hash)``; workers claim with
  ``SELECT ... FOR UPDATE SKIP LOCKED`` and acknowledge into
  ``tutor.embedding_results``.
- This module never opens connections, never logs DSNs/passwords and never
  imports psycopg itself: callers pass a psycopg3-compatible connection.
"""

from __future__ import annotations

import contextlib
import copy
import hashlib
import json
from datetime import datetime, timezone
from typing import Any, Iterator, Mapping

from .ingest_lease import (
    ACK_EMBEDDED_SQL,
    CLAIM_SQL,
    CLAIM_UPDATE_SQL,
    RELEASE_CLAIM_SQL,
    RETIRE_EXHAUSTED_SQL,
    lease_seconds,
    max_attempts,
)
from .projection import (
    APPROVED_LICENSES,
    APPROVED_SOURCE_FIELDS,
    HARD_FORBIDDEN_FIELDS,
    PROVENANCE_KEYS,
    extract_allowed_projection,
    parse_iso8601_utc,
)

SCHEMA_NAME = "tutor"
QUEUE_TABLE = "tutor.embedding_queue"
RESULTS_TABLE = "tutor.embedding_results"
IDEMPOTENCY_KEY = ("source_id", "revision", "chunk_hash")
FAKE_EMBEDDING_LABEL = "fake-deterministic-sha256-v1"

_LICENSE_LIST_SQL = ", ".join("'" + lic.replace("'", "''") + "'" for lic in sorted(APPROVED_LICENSES))

SCHEMA_DDL = [
    "CREATE SCHEMA IF NOT EXISTS tutor",
    f"""
    CREATE TABLE IF NOT EXISTS tutor.embedding_queue (
        id bigserial PRIMARY KEY,
        source_id text NOT NULL,
        revision bigint NOT NULL,
        chunk_hash text NOT NULL,
        source_type text NOT NULL,
        language text NOT NULL,
        domain_id text NOT NULL,
        acl_scope text NOT NULL,
        pillar text NOT NULL,
        owner text NOT NULL,
        license text NOT NULL,
        attribution text NOT NULL,
        approved_by text NOT NULL,
        expires_at timestamptz NOT NULL,
        payload jsonb NOT NULL,
        status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'claimed', 'embedded', 'retired')),
        enqueued_at timestamptz NOT NULL DEFAULT now(),
        claimed_at timestamptz,
        claimed_by text,
        attempts integer NOT NULL DEFAULT 0,
        embedded_at timestamptz,
        CONSTRAINT tutor_embedding_queue_source_rev_chunk_key UNIQUE (source_id, revision, chunk_hash),
        CONSTRAINT tutor_embedding_queue_license_allowed CHECK (license IN ({_LICENSE_LIST_SQL}))
    )
    """,
    "CREATE INDEX IF NOT EXISTS tutor_embedding_queue_pending_idx ON tutor.embedding_queue (status, id)",
    """
    CREATE TABLE IF NOT EXISTS tutor.embedding_results (
        id bigserial PRIMARY KEY,
        queue_id bigint NOT NULL REFERENCES tutor.embedding_queue(id) ON DELETE CASCADE,
        source_id text NOT NULL,
        revision bigint NOT NULL,
        chunk_hash text NOT NULL,
        model_label text NOT NULL,
        embedding jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT tutor_embedding_results_queue_id_key UNIQUE (queue_id)
    )
    """,
]

INSERT_QUEUE_SQL = """
    INSERT INTO tutor.embedding_queue
        (source_id, revision, chunk_hash, source_type, language, domain_id, acl_scope,
         pillar, owner, license, attribution, approved_by, expires_at, payload)
    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb)
    ON CONFLICT (source_id, revision, chunk_hash) DO NOTHING
    RETURNING id
"""

REQUIRED_PROVENANCE_KEYS = tuple(k for k in PROVENANCE_KEYS if k != "sourceType")


@contextlib.contextmanager
def _transaction(conn: Any) -> Iterator[None]:
    """Use a real transaction on autocommit connections, commit/rollback otherwise."""
    if getattr(conn, "autocommit", True):
        with conn.transaction():
            yield
        return
    try:
        yield
        conn.commit()
    except Exception:
        conn.rollback()
        raise


def ensure_queue_schema(conn: Any) -> None:
    """Idempotently create the queue schema/tables in PostgreSQL 17."""
    with conn.cursor() as cur:
        for statement in SCHEMA_DDL:
            cur.execute(statement)


def build_allowlist_payload(record: Mapping[str, Any]) -> dict[str, Any]:
    """Build the exported embedding payload from an allowlist projection record only.

    Drops raw manifest/lineage and keeps only the exact approved content fields
    for the source type plus provenance and projected text.
    """
    source_type = str(record.get("sourceType", ""))
    if source_type not in APPROVED_SOURCE_FIELDS:
        raise ValueError(f"unapproved source type: {source_type}")
    projected = record.get("projectedFields")
    if not isinstance(projected, Mapping):
        raise ValueError("projectedFields missing")
    allowed = APPROVED_SOURCE_FIELDS[source_type]
    if set(projected.keys()) != set(allowed):
        raise ValueError("projectedFields must equal the approved allowlist exactly")
    provenance = record.get("provenance")
    if not isinstance(provenance, Mapping):
        raise ValueError("provenance missing")
    missing = [k for k in REQUIRED_PROVENANCE_KEYS if k not in provenance or provenance[k] in (None, "")]
    if missing:
        raise ValueError("provenance missing fields: " + ",".join(missing))
    return {
        "sourceType": source_type,
        "projectedFields": copy.deepcopy(dict(projected)),
        "provenance": copy.deepcopy(dict(provenance)),
        "text": str(record.get("text", "")),
    }


def chunk_hash_for_payload(payload: Mapping[str, Any]) -> str:
    canonical = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def build_queue_row_from_record(record: Mapping[str, Any]) -> dict[str, Any]:
    payload = build_allowlist_payload(record)
    prov = payload["provenance"]
    expires_epoch = parse_iso8601_utc(str(prov["expiresAt"]))
    expires_at = datetime.fromtimestamp(expires_epoch, tz=timezone.utc)
    return {
        "source_id": str(prov["sourceId"]),
        "revision": int(prov["revision"]),
        "chunk_hash": chunk_hash_for_payload(payload),
        "source_type": payload["sourceType"],
        "language": str(prov["locale"]),
        "domain_id": str(prov["domainId"]),
        "acl_scope": str(prov["aclScope"]),
        "pillar": str(prov["pillar"]),
        "owner": str(prov["owner"]),
        "license": str(prov["license"]),
        "attribution": str(prov["attribution"]),
        "approved_by": str(prov["approvedBy"]),
        "expires_at": expires_at,
        "payload": payload,
    }


def _rejected_outcome(source: Mapping[str, Any] | None, reason: str, detail: Any = "") -> dict[str, Any]:
    return {
        "accepted": False,
        "enqueued": False,
        "inserted": 0,
        "reason": reason,
        "detail": detail,
        "sourceId": source.get("sourceId") if isinstance(source, Mapping) else None,
        "rowId": None,
        "chunkHash": None,
        "sqlExecuted": False,
    }


def enqueue_approved_projection(
    conn: Any,
    source_doc: Mapping[str, Any],
    now_epoch: float,
    now_iso: str | None = None,
) -> dict[str, Any]:
    """Validate license/expiry/revocation, then insert one allowlisted row.

    All validation happens BEFORE any cursor/SQL call. Rejected sources return
    ``inserted == 0``, ``sqlExecuted == False`` and never touch ``conn``.
    """
    if not isinstance(source_doc, Mapping):
        return _rejected_outcome(None, "invalid-source", "")
    try:
        result = extract_allowed_projection(source_doc, now_epoch, now_iso=now_iso)
    except (KeyError, TypeError, ValueError) as exc:
        return _rejected_outcome(source_doc, "provenance-missing", type(exc).__name__)
    if not result.get("accepted"):
        return _rejected_outcome(source_doc, str(result.get("reason", "rejected")), result.get("detail", ""))

    row = build_queue_row_from_record(result["record"])
    payload_json = json.dumps(row["payload"], ensure_ascii=False, sort_keys=True)
    with _transaction(conn):
        with conn.cursor() as cur:
            cur.execute(
                INSERT_QUEUE_SQL,
                (
                    row["source_id"],
                    row["revision"],
                    row["chunk_hash"],
                    row["source_type"],
                    row["language"],
                    row["domain_id"],
                    row["acl_scope"],
                    row["pillar"],
                    row["owner"],
                    row["license"],
                    row["attribution"],
                    row["approved_by"],
                    row["expires_at"],
                    payload_json,
                ),
            )
            inserted_row = cur.fetchone()
    return {
        "accepted": True,
        "enqueued": inserted_row is not None,
        "inserted": 1 if inserted_row is not None else 0,
        "reason": None,
        "detail": "duplicate-idempotent-replay" if inserted_row is None else "",
        "sourceId": row["source_id"],
        "rowId": int(inserted_row[0]) if inserted_row is not None else None,
        "chunkHash": row["chunk_hash"],
        "sqlExecuted": True,
    }


def claim_next_for_embedding(conn: Any, worker_id: str) -> dict[str, Any] | None:
    """Atomically claim one claimable row with real FOR UPDATE SKIP LOCKED.

    A row abandoned by a dead worker is reclaimed once its lease expired, and a
    row that spent its attempt budget is retired instead of being re-claimed.
    """
    if not worker_id:
        raise ValueError("worker_id is required")
    lease = lease_seconds()
    attempts_cap = max_attempts()
    with _transaction(conn):
        with conn.cursor() as cur:
            cur.execute(RETIRE_EXHAUSTED_SQL, (attempts_cap, lease))
            cur.execute(CLAIM_SQL, (attempts_cap, lease))
            row = cur.fetchone()
            if row is None:
                return None
            cur.execute(CLAIM_UPDATE_SQL, (worker_id, int(row[0])))
            attempts = int(cur.fetchone()[0])
    payload = row[14]
    if isinstance(payload, str):
        payload = json.loads(payload)
    expires_at = row[13]
    return {
        "rowId": int(row[0]),
        "sourceId": str(row[1]),
        "revision": int(row[2]),
        "chunkHash": str(row[3]),
        "sourceType": str(row[4]),
        "language": str(row[5]),
        "domainId": str(row[6]),
        "aclScope": str(row[7]),
        "pillar": str(row[8]),
        "owner": str(row[9]),
        "license": str(row[10]),
        "attribution": str(row[11]),
        "approvedBy": str(row[12]),
        "expiresAt": expires_at.astimezone(timezone.utc).isoformat() if hasattr(expires_at, "astimezone") else str(expires_at),
        "payload": payload,
        "attempts": attempts,
        "claimedBy": worker_id,
    }


def release_claim(conn: Any, row_id: int, worker_id: str | None = None) -> bool:
    """Return a claimed row to ``pending`` after a failed embed.

    The attempt already charged by the claim is kept, so a source that always
    fails cannot retry forever. ``worker_id`` scopes the release to the claimer
    so a worker can never release a row another worker now owns.
    """
    with _transaction(conn):
        with conn.cursor() as cur:
            cur.execute(RELEASE_CLAIM_SQL, (int(row_id), worker_id, worker_id))
            return cur.fetchone() is not None


def ack_embedding(
    conn: Any,
    row_id: int,
    embedding: Mapping[str, Any],
    model_label: str = FAKE_EMBEDDING_LABEL,
    *,
    worker_id: str | None = None,
) -> bool:
    """Record an embedding result for a claimed row and mark it embedded.

    Only a live claim may finalize the row: when ``worker_id`` is supplied the
    update also requires that this worker still owns the claim and that its
    lease has not expired, so a stale worker cannot overwrite the result of the
    worker that reclaimed the row.
    """
    with _transaction(conn):
        with conn.cursor() as cur:
            cur.execute(ACK_EMBEDDED_SQL, (int(row_id), worker_id, worker_id, lease_seconds()))
            row = cur.fetchone()
            if row is None:
                return False
            cur.execute(
                """
                INSERT INTO tutor.embedding_results
                    (queue_id, source_id, revision, chunk_hash, model_label, embedding)
                VALUES (%s, %s, %s, %s, %s, %s::jsonb)
                ON CONFLICT (queue_id) DO NOTHING
                """,
                (
                    int(row_id),
                    str(row[0]),
                    int(row[1]),
                    str(row[2]),
                    model_label,
                    json.dumps(dict(embedding), ensure_ascii=False, sort_keys=True),
                ),
            )
    return True


def consume_next_for_embedding(
    conn: Any,
    worker_id: str,
    embed_callback: Any,
    model_label: str = FAKE_EMBEDDING_LABEL,
) -> dict[str, Any] | None:
    """Minimal worker loop step: claim -> embed_callback(payload) -> ack.

    A failing callback releases the claim before the error propagates, so the
    row never stays ``claimed`` because the embedder raised.
    """
    claimed = claim_next_for_embedding(conn, worker_id)
    if claimed is None:
        return None
    try:
        embedding = embed_callback(claimed["payload"])
    except Exception:
        release_claim(conn, claimed["rowId"], worker_id)
        raise
    acked = ack_embedding(conn, claimed["rowId"], embedding, model_label=model_label, worker_id=worker_id)
    return {
        "rowId": claimed["rowId"],
        "sourceId": claimed["sourceId"],
        "revision": claimed["revision"],
        "chunkHash": claimed["chunkHash"],
        "embedding": embedding,
        "modelLabel": model_label,
        "acked": acked,
    }


def retire_pending_if_disallowed(conn: Any, source_doc: Mapping[str, Any], now_epoch: float) -> dict[str, Any]:
    """Re-check an already queued source before claim; retire it if revoked/expired."""
    try:
        result = extract_allowed_projection(source_doc, now_epoch)
    except (KeyError, TypeError, ValueError) as exc:
        result = {"accepted": False, "reason": "provenance-missing", "detail": type(exc).__name__}
    if result.get("accepted"):
        return {"stillAccepted": True, "retired": 0, "reason": None}
    source_id = str(source_doc.get("sourceId", ""))
    revision = int(source_doc.get("revision", 0))
    with _transaction(conn):
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE tutor.embedding_queue
                SET status = 'retired'
                WHERE source_id = %s AND revision = %s AND status = 'pending'
                RETURNING id
                """,
                (source_id, revision),
            )
            retired_ids = [int(r[0]) for r in cur.fetchall()]
    return {"stillAccepted": False, "retired": len(retired_ids), "retiredRowIds": retired_ids, "reason": result.get("reason")}


def queue_counts(conn: Any) -> dict[str, int]:
    counts = {"pending": 0, "claimed": 0, "embedded": 0, "retired": 0, "total": 0}
    with conn.cursor() as cur:
        cur.execute("SELECT status, count(*) FROM tutor.embedding_queue GROUP BY status")
        for status, count in cur.fetchall():
            counts[str(status)] = int(count)
            counts["total"] += int(count)
    return counts


def list_queue_rows(conn: Any) -> dict[str, list[dict[str, Any]]]:
    columns = (
        "id, source_id, revision, chunk_hash, source_type, language, domain_id, acl_scope, "
        "pillar, owner, license, attribution, approved_by, expires_at, payload, status, claimed_by, attempts"
    )
    with conn.cursor() as cur:
        cur.execute(f"SELECT {columns} FROM tutor.embedding_queue ORDER BY id")
        rows = cur.fetchall()
        cur.execute(
            "SELECT id, queue_id, source_id, revision, chunk_hash, model_label, embedding "
            "FROM tutor.embedding_results ORDER BY id"
        )
        result_rows = cur.fetchall()
    out = []
    for r in rows:
        payload = r[14]
        if isinstance(payload, str):
            payload = json.loads(payload)
        expires_at = r[13]
        out.append(
            {
                "id": int(r[0]),
                "source_id": str(r[1]),
                "revision": int(r[2]),
                "chunk_hash": str(r[3]),
                "source_type": str(r[4]),
                "language": str(r[5]),
                "domain_id": str(r[6]),
                "acl_scope": str(r[7]),
                "pillar": str(r[8]),
                "owner": str(r[9]),
                "license": str(r[10]),
                "attribution": str(r[11]),
                "approved_by": str(r[12]),
                "expires_at": expires_at.astimezone(timezone.utc).isoformat() if hasattr(expires_at, "astimezone") else str(expires_at),
                "payload": payload,
                "status": str(r[15]),
                "claimed_by": r[16],
                "attempts": int(r[17]),
            }
        )
    results = []
    for r in result_rows:
        embedding = r[6]
        if isinstance(embedding, str):
            embedding = json.loads(embedding)
        results.append(
            {
                "id": int(r[0]),
                "queue_id": int(r[1]),
                "source_id": str(r[2]),
                "revision": int(r[3]),
                "chunk_hash": str(r[4]),
                "model_label": str(r[5]),
                "embedding": embedding,
            }
        )
    return {"queue": out, "results": results}


def forbidden_fields() -> tuple[str, ...]:
    return HARD_FORBIDDEN_FIELDS
