CREATE TABLE identity.users (
    id              UUID PRIMARY KEY,
    domain_id       TEXT NOT NULL,
    uid             BIGINT NOT NULL,
    username        TEXT NOT NULL,
    display_name    TEXT NOT NULL DEFAULT '',
    email_hash      CHAR(64),
    email_encrypted BYTEA,
    password_hash   TEXT,
    roles           TEXT[] NOT NULL DEFAULT ARRAY['learner']::TEXT[],
    status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'erased')),
    auth_version    INT NOT NULL DEFAULT 1,
    created_at      TIMESTAMPTZ NOT NULL,
    updated_at      TIMESTAMPTZ NOT NULL,
    UNIQUE (domain_id, username),
    UNIQUE (domain_id, uid)
);

CREATE TABLE identity.uid_counters (
    domain_id   TEXT PRIMARY KEY,
    last_uid    BIGINT NOT NULL DEFAULT 0 CHECK (last_uid >= 0),
    updated_at  TIMESTAMPTZ NOT NULL
);

CREATE TABLE identity.sessions (
    id           CHAR(64) PRIMARY KEY,
    domain_id    TEXT NOT NULL,
    user_id      UUID NOT NULL REFERENCES identity.users(id),
    uid          BIGINT NOT NULL,
    auth_method  TEXT NOT NULL DEFAULT 'cookie' CHECK (auth_method IN ('cookie', 'oidc')),
    created_at   TIMESTAMPTZ NOT NULL,
    last_seen_at TIMESTAMPTZ NOT NULL,
    expires_at   TIMESTAMPTZ NOT NULL
);
CREATE INDEX idx_sessions_domain_uid ON identity.sessions (domain_id, uid);
CREATE INDEX idx_sessions_expires_at ON identity.sessions (expires_at);

CREATE TABLE identity.password_resets (
    id          UUID PRIMARY KEY,
    domain_id   TEXT NOT NULL,
    user_id     UUID NOT NULL REFERENCES identity.users(id),
    uid         BIGINT NOT NULL,
    token_hash  CHAR(64) NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL,
    expires_at  TIMESTAMPTZ NOT NULL,
    consumed_at TIMESTAMPTZ,
    UNIQUE (token_hash, domain_id)
);
CREATE INDEX idx_resets_user_recent ON identity.password_resets (domain_id, uid, created_at DESC);
CREATE INDEX idx_resets_active_claim ON identity.password_resets (token_hash, domain_id) WHERE consumed_at IS NULL;
CREATE INDEX idx_resets_expires_at ON identity.password_resets (expires_at);

CREATE TABLE identity.email_tokens (
    id          UUID PRIMARY KEY,
    domain_id   TEXT NOT NULL,
    user_id     UUID NOT NULL REFERENCES identity.users(id),
    uid         BIGINT NOT NULL,
    token_hash  CHAR(64) NOT NULL,
    purpose     TEXT NOT NULL CHECK (purpose IN ('verify', 'change')),
    created_at  TIMESTAMPTZ NOT NULL,
    expires_at  TIMESTAMPTZ NOT NULL,
    consumed_at TIMESTAMPTZ,
    UNIQUE (token_hash, domain_id)
);
CREATE INDEX idx_email_tokens_active_claim ON identity.email_tokens (token_hash, domain_id) WHERE consumed_at IS NULL;
CREATE INDEX idx_email_tokens_expires_at ON identity.email_tokens (expires_at);

CREATE TABLE identity.external_identities (
    link_key    TEXT PRIMARY KEY,
    domain_id   TEXT NOT NULL,
    user_id     UUID NOT NULL REFERENCES identity.users(id),
    uid         BIGINT NOT NULL,
    issuer      TEXT NOT NULL,
    subject     TEXT NOT NULL,
    linked_at   TIMESTAMPTZ NOT NULL,
    UNIQUE (issuer, subject)
);
CREATE INDEX idx_externals_user ON identity.external_identities (domain_id, uid);

CREATE TABLE identity.oidc_states (
    id              CHAR(64) PRIMARY KEY,
    domain_id       TEXT NOT NULL,
    session_id_hash CHAR(64),
    nonce_hash      CHAR(64) NOT NULL,
    pkce_verifier   TEXT,
    redirect_path   TEXT NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL,
    expires_at      TIMESTAMPTZ NOT NULL
);
CREATE INDEX idx_oidc_states_expires_at ON identity.oidc_states (expires_at);
