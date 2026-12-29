-- Phase 82: learner tutor consent/context storage and field-level erasure audit trail.
-- Expand-only migration (safe for rollback windows). Stores SHA-256 subject_hash in erasure_runs
-- so erased learner identifiers are never persisted in audit records.

CREATE TABLE tutor.learner_context_records (
    domain_id               TEXT NOT NULL,
    uid                     BIGINT NOT NULL,
    problem_id              INT NOT NULL,
    consent_state           TEXT NOT NULL CHECK (consent_state IN ('granted', 'denied', 'revoked')),
    draft_question          TEXT,
    code_selection_opt_in   TEXT,
    expires_at              TIMESTAMPTZ,
    erased_at               TIMESTAMPTZ,
    updated_at              TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (domain_id, uid, problem_id)
);
CREATE INDEX idx_tutor_learner_context_expires
    ON tutor.learner_context_records (expires_at)
    WHERE expires_at IS NOT NULL;

CREATE TABLE tutor.erasure_runs (
    run_id              UUID PRIMARY KEY,
    domain_id           TEXT NOT NULL,
    subject_hash        CHAR(64) NOT NULL,
    requested_by_uid    BIGINT NOT NULL,
    erased_row_count    INT NOT NULL CHECK (erased_row_count >= 0),
    tombstone_id        BIGINT NOT NULL,
    reason              TEXT NOT NULL,
    executed_at         TIMESTAMPTZ NOT NULL
);
CREATE INDEX idx_tutor_erasure_runs_subject
    ON tutor.erasure_runs (domain_id, subject_hash, executed_at DESC);
