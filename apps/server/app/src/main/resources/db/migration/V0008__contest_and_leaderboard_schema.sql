CREATE TABLE contest.contests (
    id          UUID PRIMARY KEY,
    domain_id   TEXT NOT NULL,
    slug        TEXT NOT NULL,
    title       TEXT NOT NULL,
    status      TEXT NOT NULL CHECK (status IN ('draft', 'scheduled', 'running', 'frozen', 'ended', 'archived')),
    start_at    TIMESTAMPTZ NOT NULL,
    freeze_at   TIMESTAMPTZ,
    end_at      TIMESTAMPTZ NOT NULL,
    rules       JSONB NOT NULL DEFAULT '{}'::JSONB,
    created_at  TIMESTAMPTZ NOT NULL,
    updated_at  TIMESTAMPTZ NOT NULL,
    CHECK (end_at > start_at),
    CHECK (freeze_at IS NULL OR (freeze_at >= start_at AND freeze_at <= end_at)),
    CHECK (jsonb_typeof(rules) = 'object' AND pg_column_size(rules) <= 65536),
    UNIQUE (domain_id, slug)
);
CREATE INDEX idx_contests_domain_status ON contest.contests (domain_id, status, start_at DESC);

CREATE TABLE contest.registrations (
    domain_id   TEXT NOT NULL,
    contest_id  UUID NOT NULL REFERENCES contest.contests(id),
    uid         BIGINT NOT NULL,
    joined_at   TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (domain_id, contest_id, uid)
);
CREATE INDEX idx_contest_reg_joined ON contest.registrations (domain_id, contest_id, joined_at ASC);

CREATE TABLE contest.clarifications (
    id          UUID PRIMARY KEY,
    domain_id   TEXT NOT NULL,
    contest_id  UUID NOT NULL REFERENCES contest.contests(id),
    uid         BIGINT NOT NULL,
    visibility  TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'public')),
    question    TEXT NOT NULL,
    answer      TEXT,
    created_at  TIMESTAMPTZ NOT NULL,
    answered_at TIMESTAMPTZ
);
CREATE INDEX idx_contest_clar_recent ON contest.clarifications (domain_id, contest_id, created_at DESC);

CREATE TABLE leaderboard.user_profiles (
    domain_id   TEXT NOT NULL,
    uid         BIGINT NOT NULL,
    touched_at  TIMESTAMPTZ NOT NULL,
    summary     JSONB NOT NULL DEFAULT '{}'::JSONB,
    PRIMARY KEY (domain_id, uid),
    CHECK (jsonb_typeof(summary) = 'object')
);

CREATE TABLE leaderboard.contest_standings (
    domain_id       TEXT NOT NULL,
    contest_id      UUID NOT NULL,
    view_scope      TEXT NOT NULL CHECK (view_scope IN ('public_frozen', 'staff_live')),
    uid             BIGINT NOT NULL,
    solved_count    INT NOT NULL DEFAULT 0,
    total_score     NUMERIC(12,2) NOT NULL DEFAULT 0,
    penalty_sec     BIGINT NOT NULL DEFAULT 0,
    last_ac_at      TIMESTAMPTZ,
    detail          JSONB NOT NULL DEFAULT '{}'::JSONB,
    epoch           BIGINT NOT NULL DEFAULT 1,
    updated_at      TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (domain_id, contest_id, view_scope, uid),
    CHECK (jsonb_typeof(detail) = 'object')
);
CREATE INDEX idx_contest_standings_rank
    ON leaderboard.contest_standings (domain_id, contest_id, view_scope, total_score DESC, solved_count DESC, penalty_sec ASC, last_ac_at ASC, uid ASC);
