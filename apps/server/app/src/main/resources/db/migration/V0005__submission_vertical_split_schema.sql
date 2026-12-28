-- Vertical Split 4-table design (ADR 0015 v2 #2, #3, #6, #7, #8)
CREATE TABLE submission.records (
    id                  UUID PRIMARY KEY,
    domain_id           TEXT NOT NULL,
    uid                 BIGINT NOT NULL,
    pid                 INT NOT NULL,
    contest_id          UUID,
    revision_id         UUID NOT NULL,
    purpose             TEXT NOT NULL CHECK (purpose IN ('run', 'submit', 'rejudge')),
    run_kind            TEXT CHECK (run_kind IN ('sample', 'custom')),
    pillar              TEXT NOT NULL CHECK (pillar IN ('algorithm', 'sql', 'patterns', 'sysdesign')),
    mode                TEXT NOT NULL,
    runtime_id          TEXT NOT NULL,
    lifecycle           TEXT NOT NULL CHECK (lifecycle IN ('queued', 'running', 'finished', 'cancelled', 'failed_infra')),
    verdict             TEXT,
    score               NUMERIC(10,2),
    stars               SMALLINT CHECK (stars IS NULL OR stars BETWEEN 0 AND 3),
    generation          INT NOT NULL DEFAULT 1 CHECK (generation >= 1),
    sequence            INT NOT NULL DEFAULT 1 CHECK (sequence >= 1),
    custom_run_verified BOOLEAN NOT NULL DEFAULT FALSE,
    rejudge_batch_id    UUID,
    created_at          TIMESTAMPTZ NOT NULL,
    finished_at         TIMESTAMPTZ
) WITH (fillfactor = 80);

CREATE INDEX idx_records_history_cursor
    ON submission.records (domain_id, uid, created_at DESC, id DESC);
CREATE INDEX idx_records_active
    ON submission.records (domain_id, uid, lifecycle)
    WHERE lifecycle IN ('queued', 'running');
CREATE INDEX idx_records_problem_timeline
    ON submission.records (domain_id, purpose, pid, created_at ASC)
    INCLUDE (uid, verdict, score, stars);
CREATE INDEX idx_records_contest_scoreboard
    ON submission.records (domain_id, contest_id, created_at ASC, id ASC)
    INCLUDE (uid, pid, verdict, score)
    WHERE purpose = 'submit' AND contest_id IS NOT NULL;
CREATE INDEX idx_records_finished_replay
    ON submission.records (domain_id, purpose, lifecycle, created_at ASC, id ASC)
    WHERE lifecycle = 'finished';
CREATE INDEX idx_records_game_weekly
    ON submission.records (domain_id, created_at ASC, id ASC)
    INCLUDE (uid, pid, stars, verdict)
    WHERE purpose = 'submit' AND lifecycle = 'finished';

CREATE TABLE submission.record_payloads (
    record_id           UUID PRIMARY KEY REFERENCES submission.records(id),
    source_code         TEXT,
    source_sha256       CHAR(64) NOT NULL,
    custom_input        TEXT,
    manifest_snapshot   JSONB,
    erased_at           TIMESTAMPTZ,
    CHECK (source_code IS NULL OR octet_length(source_code) <= 262144),
    CHECK (custom_input IS NULL OR octet_length(custom_input) <= 65536),
    CHECK (manifest_snapshot IS NULL OR (jsonb_typeof(manifest_snapshot) = 'object' AND pg_column_size(manifest_snapshot) <= 524288))
);

CREATE TABLE submission.record_results (
    record_id       UUID NOT NULL REFERENCES submission.records(id),
    generation      INT NOT NULL CHECK (generation >= 1),
    public_result   JSONB NOT NULL,
    recorded_at     TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (record_id, generation),
    CHECK (jsonb_typeof(public_result) = 'object' AND pg_column_size(public_result) <= 524288)
);

CREATE TABLE submission.record_private_results (
    record_id       UUID NOT NULL REFERENCES submission.records(id),
    generation      INT NOT NULL CHECK (generation >= 1),
    private_result  JSONB NOT NULL,
    recorded_at     TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (record_id, generation),
    CHECK (jsonb_typeof(private_result) = 'object' AND pg_column_size(private_result) <= 1048576)
);

CREATE TABLE submission.record_histories (
    id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    record_id       UUID NOT NULL REFERENCES submission.records(id),
    generation      INT NOT NULL CHECK (generation >= 1),
    revision_id     UUID NOT NULL,
    lifecycle       TEXT NOT NULL,
    verdict         TEXT,
    score           NUMERIC(10,2),
    stars           SMALLINT,
    recorded_at     TIMESTAMPTZ NOT NULL,
    UNIQUE (record_id, generation)
);

CREATE TABLE submission.rejudge_batches (
    id              UUID PRIMARY KEY,
    domain_id       TEXT NOT NULL,
    problem_id      INT NOT NULL,
    target_rev_id   UUID NOT NULL,
    requested_by    BIGINT NOT NULL,
    reason          TEXT NOT NULL,
    status          TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'cancelled')),
    total_records   INT NOT NULL DEFAULT 0,
    done_records    INT NOT NULL DEFAULT 0,
    created_at      TIMESTAMPTZ NOT NULL,
    finished_at     TIMESTAMPTZ
);

CREATE TABLE submission.operations (
    id                  UUID PRIMARY KEY,
    domain_id           TEXT NOT NULL,
    uid                 BIGINT NOT NULL,
    purpose             TEXT NOT NULL CHECK (purpose IN ('run', 'submit', 'rejudge', 'game_run')),
    key_hash            CHAR(64) NOT NULL,
    fingerprint_sha256  CHAR(64) NOT NULL,
    record_id           UUID NOT NULL REFERENCES submission.records(id),
    created_at          TIMESTAMPTZ NOT NULL,
    expires_at          TIMESTAMPTZ,
    UNIQUE (domain_id, uid, purpose, key_hash)
);
CREATE INDEX idx_operations_expires ON submission.operations (expires_at) WHERE expires_at IS NOT NULL;

CREATE TABLE submission.outbox_events (
    event_id        UUID PRIMARY KEY,
    event_type      TEXT NOT NULL,
    schema_version  INT NOT NULL DEFAULT 1,
    domain_id       TEXT NOT NULL,
    aggregate_id    UUID NOT NULL,
    generation      INT NOT NULL,
    correlation_id  TEXT,
    payload         JSONB NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL,
    published_at    TIMESTAMPTZ,
    CHECK (jsonb_typeof(payload) = 'object')
);
CREATE INDEX idx_outbox_unpublished ON submission.outbox_events (created_at ASC)
    WHERE published_at IS NULL;
