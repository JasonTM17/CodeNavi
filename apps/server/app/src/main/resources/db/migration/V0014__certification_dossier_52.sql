-- Phase 52 Dossier certification storage with separate external attestation allowlist.
-- Zero self-attestation: role_judging_rw receives SELECT-only on certification_attestations.

CREATE TABLE judging.certification_attestations (
    profile_digest      TEXT PRIMARY KEY CHECK (length(profile_digest) BETWEEN 8 AND 200),
    capability_key      TEXT NOT NULL CHECK (length(capability_key) BETWEEN 1 AND 200),
    executor_version    TEXT NOT NULL CHECK (length(executor_version) BETWEEN 1 AND 128),
    runtime_digest      TEXT NOT NULL CHECK (length(runtime_digest) BETWEEN 1 AND 200),
    attestation_source  TEXT NOT NULL CHECK (length(attestation_source) BETWEEN 1 AND 160),
    attested_at         TIMESTAMPTZ NOT NULL,
    revoked_at          TIMESTAMPTZ,
    revoked_reason      TEXT,
    CHECK (revoked_at IS NULL OR revoked_at >= attested_at)
);

CREATE TABLE judging.certification_records (
    cert_key            TEXT PRIMARY KEY CHECK (length(cert_key) BETWEEN 12 AND 512),
    pillar              TEXT NOT NULL CHECK (pillar IN ('algorithm', 'sql', 'system_design', 'design_pattern')),
    problem_id          INT NOT NULL CHECK (problem_id >= 1),
    contract_version    INT NOT NULL CHECK (contract_version >= 1),
    runtime_id          TEXT NOT NULL CHECK (length(runtime_id) BETWEEN 1 AND 64),
    manifest_digest     TEXT NOT NULL CHECK (length(manifest_digest) BETWEEN 8 AND 200),
    profile_digest      TEXT NOT NULL CHECK (length(profile_digest) BETWEEN 8 AND 200),
    positive_ok         BOOLEAN NOT NULL,
    negative_ok         BOOLEAN NOT NULL,
    leak_guard_ok       BOOLEAN NOT NULL,
    perf_ok             BOOLEAN NOT NULL,
    skipped             BOOLEAN NOT NULL DEFAULT FALSE,
    infra_error_code    TEXT,
    evidence_sha256     CHAR(64) NOT NULL CHECK (evidence_sha256 ~ '^[0-9a-f]{64}$'),
    recorded_at         TIMESTAMPTZ NOT NULL
);

CREATE INDEX idx_cert_records_pillar_profile
    ON judging.certification_records (pillar, profile_digest);

-- Least-privilege grants aligned with V0013 zero-trust model
GRANT SELECT ON judging.certification_attestations TO role_judging_rw;
GRANT SELECT, INSERT, UPDATE ON judging.certification_records TO role_judging_rw;
GRANT SELECT ON judging.certification_attestations, judging.certification_records TO role_staff_ro;
