-- Additive hardening on identity.* for email verification, auth_version session binding,
-- and persistent brute-force lockout state (GAP-AUTH-1..8).

ALTER TABLE identity.users
    ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS failed_login_attempts INT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS last_failed_login_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS password_updated_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_domain_email_hash
    ON identity.users (domain_id, email_hash)
    WHERE email_hash IS NOT NULL;

ALTER TABLE identity.sessions
    ADD COLUMN IF NOT EXISTS auth_version INT NOT NULL DEFAULT 1;

CREATE INDEX IF NOT EXISTS idx_sessions_user_auth_version
    ON identity.sessions (domain_id, user_id, auth_version);

CREATE INDEX IF NOT EXISTS idx_email_tokens_user_recent
    ON identity.email_tokens (domain_id, uid, created_at DESC);
