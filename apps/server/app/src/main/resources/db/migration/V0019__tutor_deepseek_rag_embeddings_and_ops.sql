-- Phase 12 (P12 / OVL-10 / RAG-01..03): Unified Tutor RAG provenance, source checksums,
-- runtime kill-switch flags (<60s SLA), and optional pgvector HNSW embedding index.
-- Additive and idempotent: safe on both stock postgres:17 and pgvector-enabled PG17 images.

CREATE TABLE IF NOT EXISTS tutor.source_checksums (
    domain_id       TEXT NOT NULL,
    source_id       TEXT NOT NULL,
    revision_id     TEXT NOT NULL,
    pillar          TEXT NOT NULL CHECK (pillar IN ('algorithm', 'sql', 'patterns', 'sysdesign')),
    visibility      TEXT NOT NULL CHECK (visibility IN ('public_statement', 'public_editorial', 'approved_hint')),
    checksum_sha256 CHAR(64) NOT NULL,
    ingested_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (domain_id, source_id, revision_id)
);

CREATE TABLE IF NOT EXISTS tutor.runtime_flags (
    flag_key    TEXT PRIMARY KEY,
    enabled     BOOLEAN NOT NULL DEFAULT FALSE,
    reason      TEXT NOT NULL DEFAULT '',
    updated_by  TEXT NOT NULL DEFAULT 'system',
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Owner sign-off 6=A+DeepSeek: default fail-closed (disabled) until explicitly enabled by operator.
INSERT INTO tutor.runtime_flags (flag_key, enabled, reason, updated_by, updated_at)
VALUES ('tutor_llm_enabled', FALSE, 'default-fail-closed-6a-deepseek', 'migration-v0019', NOW())
ON CONFLICT (flag_key) DO NOTHING;

ALTER TABLE tutor.chunks
    ADD COLUMN IF NOT EXISTS provenance_visibility TEXT NOT NULL DEFAULT 'public_statement';

ALTER TABLE tutor.chunks
    ADD COLUMN IF NOT EXISTS source_checksum_sha256 CHAR(64);

-- Pre-flight pgvector check so Flyway never fails on stock PostgreSQL 17 images lacking pgvector.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'vector') THEN
        CREATE EXTENSION IF NOT EXISTS vector;
        ALTER TABLE tutor.chunks
            ADD COLUMN IF NOT EXISTS embedding vector(1536);
        CREATE INDEX IF NOT EXISTS idx_tutor_chunks_embedding_hnsw
            ON tutor.chunks USING hnsw (embedding vector_cosine_ops);
    END IF;
END
$$;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'codenavi_app') THEN
        GRANT SELECT, INSERT, UPDATE ON tutor.source_checksums TO codenavi_app;
        GRANT SELECT, UPDATE ON tutor.runtime_flags TO codenavi_app;
    END IF;
END
$$;
