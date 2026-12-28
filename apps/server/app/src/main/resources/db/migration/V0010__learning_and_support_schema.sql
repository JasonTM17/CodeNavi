CREATE TABLE learning.drafts (
    domain_id       TEXT NOT NULL,
    uid             BIGINT NOT NULL,
    problem_id      INT NOT NULL,
    language        TEXT NOT NULL,
    revision_id     UUID NOT NULL,
    content         TEXT NOT NULL,
    version         BIGINT NOT NULL DEFAULT 1 CHECK (version >= 1),
    deleted_at      TIMESTAMPTZ,
    deleted_version BIGINT,
    updated_at      TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (domain_id, uid, problem_id, language, revision_id)
);
CREATE INDEX idx_learning_drafts_gc ON learning.drafts (deleted_at) WHERE deleted_at IS NOT NULL;

CREATE TABLE learning.preferences (
    domain_id       TEXT NOT NULL,
    uid             BIGINT NOT NULL,
    settings        JSONB NOT NULL DEFAULT '{}'::JSONB,
    version         BIGINT NOT NULL DEFAULT 1,
    updated_at      TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (domain_id, uid),
    CHECK (jsonb_typeof(settings) = 'object')
);

CREATE TABLE support.tickets (
    id              UUID PRIMARY KEY,
    domain_id       TEXT NOT NULL,
    uid             BIGINT NOT NULL,
    idempotency_key TEXT NOT NULL,
    category        TEXT NOT NULL,
    status          TEXT NOT NULL CHECK (status IN ('open', 'triaging', 'resolved', 'closed')),
    problem_id      INT,
    revision_id     UUID,
    record_id       UUID,
    summary         TEXT NOT NULL,
    resolution_note TEXT,
    created_at      TIMESTAMPTZ NOT NULL,
    updated_at      TIMESTAMPTZ NOT NULL,
    UNIQUE (domain_id, uid, idempotency_key)
);
CREATE INDEX idx_tickets_status_recent ON support.tickets (domain_id, status, created_at DESC);
