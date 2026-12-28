CREATE TABLE catalog.problems (
    id                  UUID PRIMARY KEY,
    domain_id           TEXT NOT NULL,
    doc_id              INT NOT NULL,
    slug                TEXT NOT NULL,
    pillar              TEXT NOT NULL CHECK (pillar IN ('algorithm', 'sql', 'patterns', 'sysdesign')),
    mode                TEXT NOT NULL,
    difficulty          TEXT NOT NULL,
    title               TEXT NOT NULL,
    tags                TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    active_revision_id  UUID,
    visibility          TEXT NOT NULL DEFAULT 'draft' CHECK (visibility IN ('draft', 'published', 'archived')),
    sort_key            INT NOT NULL DEFAULT 0,
    metadata            JSONB NOT NULL DEFAULT '{}'::JSONB,
    created_at          TIMESTAMPTZ NOT NULL,
    updated_at          TIMESTAMPTZ NOT NULL,
    CHECK (jsonb_typeof(metadata) = 'object' AND pg_column_size(metadata) <= 65536),
    UNIQUE (domain_id, doc_id),
    UNIQUE (domain_id, slug)
);
CREATE INDEX idx_problems_catalog_page ON catalog.problems (domain_id, sort_key ASC, doc_id ASC)
    WHERE visibility = 'published';
CREATE INDEX idx_problems_pillar_mode ON catalog.problems (domain_id, pillar, mode, doc_id ASC)
    WHERE visibility = 'published';
CREATE INDEX idx_problems_tags_gin ON catalog.problems USING GIN (tags);

CREATE TABLE catalog.bookmarks (
    domain_id   TEXT NOT NULL,
    pid         INT NOT NULL,
    uid         BIGINT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (domain_id, pid, uid)
);
CREATE INDEX idx_bookmarks_user ON catalog.bookmarks (domain_id, uid, created_at DESC);
