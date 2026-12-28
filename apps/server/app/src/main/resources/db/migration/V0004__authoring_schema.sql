CREATE TABLE authoring.revisions (
    id              UUID PRIMARY KEY,
    domain_id       TEXT NOT NULL,
    problem_id      INT NOT NULL,
    status          TEXT NOT NULL CHECK (status IN ('draft', 'validated', 'approved', 'published', 'archived')),
    schema_version  INT NOT NULL DEFAULT 1,
    content_digest  CHAR(64) NOT NULL,
    author_uid      BIGINT NOT NULL,
    manifest        JSONB NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL,
    validated_at    TIMESTAMPTZ,
    CHECK (jsonb_typeof(manifest) = 'object' AND pg_column_size(manifest) <= 2097152)
);
CREATE INDEX idx_revisions_cursor ON authoring.revisions (domain_id, problem_id, created_at DESC, id DESC);

CREATE TABLE authoring.publications (
    domain_id           TEXT NOT NULL,
    problem_id          INT NOT NULL,
    active_revision_id  UUID NOT NULL REFERENCES authoring.revisions(id),
    control_epoch       BIGINT NOT NULL DEFAULT 1 CHECK (control_epoch >= 1),
    published_by_uid    BIGINT NOT NULL,
    published_at        TIMESTAMPTZ NOT NULL,
    updated_at          TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (domain_id, problem_id)
);
