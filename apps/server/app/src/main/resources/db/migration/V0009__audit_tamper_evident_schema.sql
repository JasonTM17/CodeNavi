CREATE TABLE audit.events (
    id              UUID NOT NULL,
    domain_id       TEXT NOT NULL,
    actor_uid       BIGINT,
    actor_role      TEXT NOT NULL,
    action          TEXT NOT NULL,
    target_type     TEXT NOT NULL,
    target_id       TEXT,
    request_id      TEXT,
    reason          TEXT,
    metadata        JSONB NOT NULL DEFAULT '{}'::JSONB,
    prev_hash       CHAR(64),
    entry_hash      CHAR(64) NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (created_at, id),
    CHECK (jsonb_typeof(metadata) = 'object' AND pg_column_size(metadata) <= 32768)
) PARTITION BY RANGE (created_at);

CREATE INDEX idx_audit_domain_recent ON audit.events (domain_id, created_at DESC, id DESC);

CREATE TABLE audit.events_2026_12 PARTITION OF audit.events
    FOR VALUES FROM ('2026-12-01 00:00:00+00') TO ('2027-01-01 00:00:00+00');
CREATE TABLE audit.events_2027_01 PARTITION OF audit.events
    FOR VALUES FROM ('2027-01-01 00:00:00+00') TO ('2027-02-01 00:00:00+00');
CREATE TABLE audit.events_2027_02 PARTITION OF audit.events
    FOR VALUES FROM ('2027-02-01 00:00:00+00') TO ('2027-03-01 00:00:00+00');
CREATE TABLE audit.events_2027_03 PARTITION OF audit.events
    FOR VALUES FROM ('2027-03-01 00:00:00+00') TO ('2027-04-01 00:00:00+00');
CREATE TABLE audit.events_default PARTITION OF audit.events DEFAULT;
