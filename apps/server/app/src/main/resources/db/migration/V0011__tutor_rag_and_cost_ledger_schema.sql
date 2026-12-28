CREATE TABLE tutor.index_snapshots (
    snapshot_id     TEXT PRIMARY KEY,
    version         BIGINT NOT NULL UNIQUE,
    status          TEXT NOT NULL CHECK (status IN ('staging', 'active', 'retired', 'aborted')),
    embedding_model TEXT,
    vector_dim      INT,
    chunk_count     INT NOT NULL DEFAULT 0,
    checksum_sha256 CHAR(64) NOT NULL,
    published_at    TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL
);
CREATE UNIQUE INDEX idx_tutor_single_active_snapshot ON tutor.index_snapshots (status)
    WHERE status = 'active';

CREATE TABLE tutor.chunks (
    snapshot_id      TEXT NOT NULL REFERENCES tutor.index_snapshots(snapshot_id),
    chunk_id         CHAR(64) NOT NULL,
    source_id        TEXT NOT NULL,
    revision_id      TEXT NOT NULL,
    domain_id        TEXT NOT NULL,
    pillar           TEXT NOT NULL CHECK (pillar IN ('algorithm', 'sql', 'patterns', 'sysdesign')),
    acl_scope        TEXT NOT NULL,
    revocation_epoch BIGINT NOT NULL DEFAULT 0,
    codepoint_start  INT NOT NULL,
    codepoint_end    INT NOT NULL,
    content          TEXT NOT NULL,
    exact_tokens     TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    tsv_diacritic    TSVECTOR GENERATED ALWAYS AS (to_tsvector('simple', content)) STORED,
    tsv_folded       TSVECTOR GENERATED ALWAYS AS (to_tsvector('simple', platform.immutable_unaccent(lower(content)))) STORED,
    PRIMARY KEY (snapshot_id, chunk_id)
);
CREATE INDEX idx_tutor_chunks_tsv_dia ON tutor.chunks USING GIN (tsv_diacritic);
CREATE INDEX idx_tutor_chunks_tsv_fold ON tutor.chunks USING GIN (tsv_folded);
CREATE INDEX idx_tutor_chunks_trgm ON tutor.chunks USING GIN (content gin_trgm_ops);
CREATE INDEX idx_tutor_chunks_exact ON tutor.chunks USING GIN (exact_tokens);
CREATE INDEX idx_tutor_chunks_acl ON tutor.chunks (snapshot_id, domain_id, pillar, acl_scope);

-- Independent revocation store (NO FK into index_snapshots so it survives rollback/PITR)
CREATE TABLE tutor.tombstones (
    source_id       TEXT NOT NULL,
    revision_id     TEXT NOT NULL,
    domain_id       TEXT NOT NULL,
    revoked_epoch   BIGINT NOT NULL,
    revoked_at      TIMESTAMPTZ NOT NULL,
    reason          TEXT NOT NULL,
    PRIMARY KEY (domain_id, source_id, revision_id)
);

CREATE TABLE tutor.daily_budgets (
    scope_key       TEXT NOT NULL,
    day_key         DATE NOT NULL,
    cap_usd         NUMERIC(12,6) NOT NULL CHECK (cap_usd >= 0),
    reserved_usd    NUMERIC(12,6) NOT NULL DEFAULT 0 CHECK (reserved_usd >= 0),
    spent_usd       NUMERIC(12,6) NOT NULL DEFAULT 0 CHECK (spent_usd >= 0),
    updated_at      TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (scope_key, day_key)
);

CREATE TABLE tutor.usage_ledger (
    request_id          TEXT PRIMARY KEY,
    domain_id           TEXT NOT NULL,
    uid                 BIGINT NOT NULL,
    day_key             DATE NOT NULL,
    status              TEXT NOT NULL CHECK (status IN ('reserved', 'settled', 'released', 'unknown_pending_reconcile')),
    estimated_max_usd   NUMERIC(12,6) NOT NULL,
    actual_usd          NUMERIC(12,6),
    input_tokens        INT,
    output_tokens       INT,
    provider_code       TEXT,
    created_at          TIMESTAMPTZ NOT NULL,
    updated_at          TIMESTAMPTZ NOT NULL
);
CREATE INDEX idx_usage_ledger_pending ON tutor.usage_ledger (created_at ASC)
    WHERE status = 'unknown_pending_reconcile';
