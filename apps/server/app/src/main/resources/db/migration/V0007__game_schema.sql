CREATE TABLE game.runs (
    domain_id       TEXT NOT NULL,
    uid             BIGINT NOT NULL,
    day_key         DATE NOT NULL,
    level_id        TEXT NOT NULL,
    design_digest   CHAR(64) NOT NULL,
    refs            INT NOT NULL DEFAULT 1 CHECK (refs >= 0),
    settled         BOOLEAN NOT NULL DEFAULT FALSE,
    record_id       UUID,
    held_at         TIMESTAMPTZ NOT NULL,
    settled_at      TIMESTAMPTZ,
    PRIMARY KEY (domain_id, uid, day_key, level_id, design_digest)
);
CREATE INDEX idx_game_runs_day ON game.runs (domain_id, uid, day_key);
-- ADR 0015 v2 #5: indexes ALL unsettled holds including crashed holds with refs > 0
CREATE INDEX idx_game_runs_unsettled ON game.runs (held_at ASC)
    WHERE settled = FALSE;

CREATE TABLE game.hint_unlocks (
    domain_id   TEXT NOT NULL,
    uid         BIGINT NOT NULL,
    level_id    TEXT NOT NULL,
    tier        SMALLINT NOT NULL CHECK (tier BETWEEN 1 AND 5),
    unlocked_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (domain_id, uid, level_id, tier)
);
