-- A30: deterministic audit hash-chain order + rolling monthly partitions.
--
-- 1. The chain head was resolved with `ORDER BY created_at DESC, id DESC`. Two events can share a
--    truncated microsecond, and a row committed later in time can still carry an earlier
--    `created_at`, so "latest" was not a total order on chain position. A monotonic per-insert
--    sequence gives an unambiguous head even with concurrent appends (the append path already
--    holds a per-domain advisory lock, so `seq` order equals hash-chain order).
--    `seq` is deliberately NOT part of `AuditHashChain.computeHash`, so existing hashes stay valid.
-- 2. Only partitions through 2027-03 existed (V0009); every later event landed in
--    `events_default`, which no query prunes and cannot be split without moving rows. This
--    migration pre-creates the next 12 months and installs
--    `platform.ensure_audit_partitions(months_ahead)` so a scheduler can keep rolling it forward.
--
-- Rollback (manual, only if this migration must be reverted before any dependent release):
--   DROP FUNCTION IF EXISTS platform.ensure_audit_partitions(INT);
--   DROP INDEX IF EXISTS audit.idx_audit_domain_seq;
--   ALTER TABLE audit.events DROP COLUMN IF EXISTS seq;
--   DROP SEQUENCE IF EXISTS audit.event_seq;
--   DROP TABLE IF EXISTS audit.events_2027_04; ... (only for partitions this migration created,
--     and only when no row has ever been written to them; otherwise keep the tables)
--   DELETE FROM flyway_schema_history WHERE version = '0025';
CREATE SEQUENCE IF NOT EXISTS audit.event_seq;

ALTER TABLE audit.events
    ADD COLUMN IF NOT EXISTS seq BIGINT NOT NULL DEFAULT nextval('audit.event_seq');

CREATE INDEX IF NOT EXISTS idx_audit_domain_seq
    ON audit.events (domain_id, seq DESC);

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'role_audit_rw') THEN
        GRANT USAGE, SELECT ON SEQUENCE audit.event_seq TO role_audit_rw;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'codenavi_app') THEN
        GRANT USAGE, SELECT ON SEQUENCE audit.event_seq TO codenavi_app;
    END IF;
END
$$;

CREATE OR REPLACE FUNCTION platform.ensure_audit_partitions(months_ahead INT DEFAULT 3)
RETURNS INT
LANGUAGE plpgsql
AS $$
DECLARE
    i INT := 0;
    start_month DATE;
    end_month DATE;
    part_name TEXT;
    created INT := 0;
BEGIN
    IF months_ahead < 0 OR months_ahead > 60 THEN
        RAISE EXCEPTION 'months_ahead must be between 0 and 60';
    END IF;
    WHILE i <= months_ahead LOOP
        start_month := date_trunc('month', (CURRENT_DATE + make_interval(months => i)))::date;
        end_month := (start_month + INTERVAL '1 month')::date;
        part_name := 'events_' || to_char(start_month, 'YYYY_MM');
        IF NOT EXISTS (
            SELECT 1 FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'audit' AND c.relname = part_name
        ) THEN
            EXECUTE format(
                'CREATE TABLE audit.%I PARTITION OF audit.events FOR VALUES FROM (%L) TO (%L)',
                part_name, start_month, end_month
            );
            created := created + 1;
        END IF;
        i := i + 1;
    END LOOP;
    RETURN created;
END
$$;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'role_audit_rw') THEN
        GRANT EXECUTE ON FUNCTION platform.ensure_audit_partitions(INT) TO role_audit_rw;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'codenavi_app') THEN
        GRANT EXECUTE ON FUNCTION platform.ensure_audit_partitions(INT) TO codenavi_app;
    END IF;
END
$$;

-- Pre-create the months after the static V0009 set so no traffic lands in the DEFAULT partition.
SELECT platform.ensure_audit_partitions(12);
