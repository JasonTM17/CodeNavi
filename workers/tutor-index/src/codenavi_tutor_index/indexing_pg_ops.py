"""Phase 85 PostgreSQL 17 schema/SQL operations for the Blue/Green tutor index.

Lazy psycopg connection helpers, docker-exec psql fallback, redacted errors,
Gate-1 validation and keyword search SQL. Never logs or raises connection
strings containing passwords.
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
    supplied = dict((config or {}).get("sqlWeights") or {})
    # Top-level weight keys stay supported for direct single-call overrides, but a
    # nested sqlWeights block (the locked retrieval-config shape) must win.
    for key in SQL_DEFAULT_WEIGHTS:
        if key not in supplied and key in (config or {}):
            supplied[key] = (config or {})[key]
    for key in SQL_DEFAULT_WEIGHTS:
        try:
            cfg[key] = float(supplied.get(key, SQL_DEFAULT_WEIGHTS[key]))
        except (TypeError, ValueError):
            cfg[key] = SQL_DEFAULT_WEIGHTS[key]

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
