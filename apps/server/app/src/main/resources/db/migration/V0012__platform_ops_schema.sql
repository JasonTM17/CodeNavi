CREATE TABLE platform.rate_limits (
    bucket_key      TEXT NOT NULL,
    window_start    TIMESTAMPTZ NOT NULL,
    hits            INT NOT NULL DEFAULT 1,
    expires_at      TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (bucket_key, window_start)
);
CREATE INDEX idx_rate_limits_expires ON platform.rate_limits (expires_at);

CREATE TABLE platform.erasure_tombstones (
    id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    domain_id       TEXT NOT NULL,
    subject_hash    CHAR(64) NOT NULL,
    scope           TEXT[] NOT NULL,
    erased_at       TIMESTAMPTZ NOT NULL,
    applied_to_pg   TIMESTAMPTZ,
    verified_by     TEXT
);
CREATE INDEX idx_erasure_subject ON platform.erasure_tombstones (domain_id, subject_hash);

CREATE TABLE platform.processed_events (
    consumer_name   TEXT NOT NULL,
    event_id        UUID NOT NULL,
    processed_at    TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (consumer_name, event_id)
);

CREATE TABLE platform.content_seed_runs (
    seed_key        TEXT PRIMARY KEY,
    git_sha         CHAR(40) NOT NULL,
    problem_count   INT NOT NULL,
    level_count     INT NOT NULL,
    status          TEXT NOT NULL CHECK (status IN ('applied', 'verified', 'superseded')),
    applied_at      TIMESTAMPTZ NOT NULL
);
