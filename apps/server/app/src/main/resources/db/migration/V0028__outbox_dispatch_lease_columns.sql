-- C10/RT-10: OutboxDispatcher 3-short-transaction lease/retry/dead-letter state.
-- Claim (short tx 1) leases a bounded batch; dispatchOne (short tx 2) runs per event;
-- outcome (short tx 3, outside dispatchOne's catch) increments attempts and applies
-- exponential backoff / dead-lettering so a rollback never resets attempts.

ALTER TABLE submission.outbox_events
    ADD COLUMN IF NOT EXISTS leased_until TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS next_retry_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS dead_lettered_at TIMESTAMPTZ;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'ck_outbox_events_attempts_nonnegative'
          AND conrelid = 'submission.outbox_events'::regclass
    ) THEN
        ALTER TABLE submission.outbox_events
            ADD CONSTRAINT ck_outbox_events_attempts_nonnegative CHECK (attempts >= 0);
    END IF;
END
$$;

CREATE INDEX IF NOT EXISTS ix_outbox_events_dispatch_due
    ON submission.outbox_events (next_retry_at, created_at, event_id)
    WHERE published_at IS NULL AND dead_lettered_at IS NULL;

-- C10/RT-02: statement_timeout=5s is scoped to the application role, never to the whole
-- postgres-primary cluster (Flyway DDL and seeding keep the cluster default).
ALTER ROLE codenavi_app SET statement_timeout = '5s';
