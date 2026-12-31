-- C09: idempotent post-restore RBAC replay for portable --no-owner --no-acl dumps.
-- Runs as the admin/migrator role and restores V0013 + V0026 role definitions and grants.
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'role_api_public') THEN
        CREATE ROLE role_api_public NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'role_submission_rw') THEN
        CREATE ROLE role_submission_rw NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'role_judging_rw') THEN
        CREATE ROLE role_judging_rw NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'role_staff_ro') THEN
        CREATE ROLE role_staff_ro NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'role_audit_rw') THEN
        CREATE ROLE role_audit_rw NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
    END IF;
END
$$;
-- C09: real PostgreSQL 17 least-privilege for the application login.
--
-- codenavi_app is NOSUPERUSER/NOINHERIT and a member of the five V0013 group roles. Runtime
-- transactions execute `SET LOCAL ROLE <flow role>` (safe for PgBouncer transaction pooling and
-- automatically reset on COMMIT/ROLLBACK). All schema/table/sequence/function grants are explicit
-- and idempotent so the same script shape can be replayed after a `--no-owner --no-acl` restore.

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'codenavi_app') THEN
        CREATE ROLE codenavi_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
    END IF;
END
$$;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND rolsuper) THEN
        ALTER ROLE codenavi_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
    END IF;
END
$$;

GRANT role_api_public, role_submission_rw, role_judging_rw, role_staff_ro, role_audit_rw TO codenavi_app;

-- Remove any direct table/sequence grants historically handed to codenavi_app before the
-- NOINHERIT/SET ROLE model; privileges now come exclusively from the selected group role.
DO $$
DECLARE r record;
BEGIN
    FOR r IN
        SELECT n.nspname AS schema_name, c.relname AS table_name, c.relkind
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = ANY (ARRAY[
            'identity','catalog','authoring','submission','judging','game','contest',
            'leaderboard','audit','learning','support','tutor','platform'
        ])
          AND c.relkind IN ('r','p')
    LOOP
        EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE %I.%I FROM codenavi_app', r.schema_name, r.table_name);
    END LOOP;
    FOR r IN
        SELECT n.nspname AS schema_name, c.relname AS seq_name
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = ANY (ARRAY[
            'identity','catalog','authoring','submission','judging','game','contest',
            'leaderboard','audit','learning','support','tutor','platform'
        ])
          AND c.relkind = 'S'
    LOOP
        EXECUTE format('REVOKE ALL PRIVILEGES ON SEQUENCE %I.%I FROM codenavi_app', r.schema_name, r.seq_name);
    END LOOP;
END
$$;

GRANT USAGE ON SCHEMA
    identity, catalog, authoring, submission, judging, game, contest,
    leaderboard, audit, learning, support, tutor, platform
TO role_api_public, role_submission_rw, role_judging_rw, role_staff_ro, role_audit_rw;

-- Complete grants across all 13 schemas. Per-flow exceptions
-- (submission.record_private_results, judging.certification_attestations, audit.events) are
-- revoked/regranted explicitly below so no blanket privilege can leak.
DO $$
DECLARE r record;
BEGIN
    FOR r IN
        SELECT n.nspname AS schema_name, c.relname AS table_name
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = ANY (ARRAY[
            'identity','catalog','authoring','submission','judging','game','contest',
            'leaderboard','audit','learning','support','tutor','platform'
        ])
          AND c.relkind IN ('r','p')
    LOOP
        -- role_api_public: app CRUD on all ordinary tables; exceptions handled explicitly.
        IF r.schema_name <> 'audit'
           AND NOT (r.schema_name = 'submission' AND r.table_name = 'record_private_results')
           AND NOT (r.schema_name = 'judging' AND r.table_name = 'certification_attestations')
           AND NOT (r.schema_name = 'judging' AND r.table_name = 'certification_records')
        THEN
            EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %I.%I TO role_api_public', r.schema_name, r.table_name);
        END IF;
        IF r.schema_name = 'judging' AND r.table_name = 'certification_attestations' THEN
            EXECUTE format('GRANT SELECT ON TABLE %I.%I TO role_api_public', r.schema_name, r.table_name);
        END IF;

        -- role_submission_rw: read all non-secret tables; DML on submission schema below.
        IF NOT (r.schema_name = 'submission' AND r.table_name = 'record_private_results') THEN
            EXECUTE format('GRANT SELECT ON TABLE %I.%I TO role_submission_rw', r.schema_name, r.table_name);
        END IF;
        IF r.schema_name = 'submission' AND r.table_name <> 'record_private_results' THEN
            EXECUTE format('GRANT SELECT, INSERT, UPDATE ON TABLE %I.%I TO role_submission_rw', r.schema_name, r.table_name);
        END IF;

        -- role_judging_rw: read all non-audit tables; judging/submission DML below.
        IF r.schema_name <> 'audit' THEN
            EXECUTE format('GRANT SELECT ON TABLE %I.%I TO role_judging_rw', r.schema_name, r.table_name);
        END IF;

        -- role_staff_ro: read-only across all business schemas (includes private results).
        EXECUTE format('GRANT SELECT ON TABLE %I.%I TO role_staff_ro', r.schema_name, r.table_name);
    END LOOP;
END
$$;

-- Private result isolation: public API never reads hidden testcase payloads.
REVOKE ALL ON TABLE submission.record_private_results FROM PUBLIC, role_api_public, role_audit_rw, role_submission_rw;
GRANT INSERT ON TABLE submission.record_private_results TO role_submission_rw;
GRANT SELECT, INSERT ON TABLE submission.record_private_results TO role_judging_rw;
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE submission.record_private_results FROM role_judging_rw;
GRANT SELECT ON TABLE submission.record_private_results TO role_staff_ro;

-- Certification attestations are read-only for publishing/judging and public flows.
REVOKE ALL ON TABLE judging.certification_attestations FROM PUBLIC, role_api_public, role_submission_rw, role_audit_rw;
GRANT SELECT ON TABLE judging.certification_attestations TO role_api_public, role_judging_rw, role_staff_ro;
REVOKE ALL ON TABLE judging.certification_records FROM PUBLIC, role_api_public, role_submission_rw, role_audit_rw;
GRANT SELECT ON TABLE judging.certification_records TO role_staff_ro;
GRANT SELECT, INSERT, UPDATE ON TABLE judging.certification_records TO role_judging_rw;

-- Judging worker flow needs full queue authority and result-write authority on submission.
GRANT SELECT, INSERT, UPDATE ON TABLE judging.tasks, judging.task_attempts, judging.executor_capabilities TO role_judging_rw;
GRANT SELECT, UPDATE ON TABLE submission.records, submission.record_payloads, submission.record_results, submission.record_histories TO role_judging_rw;
GRANT INSERT, UPDATE ON TABLE submission.records, submission.record_payloads, submission.record_results, submission.record_histories TO role_judging_rw;
GRANT SELECT, INSERT, UPDATE ON TABLE submission.operations, submission.rejudge_batches, submission.outbox_events TO role_judging_rw;

-- Submission flow erasure tombstone insert.
GRANT INSERT ON TABLE platform.erasure_tombstones TO role_submission_rw;

-- Audit is append-only for the app/audit/submission flows; staff can read, nobody can mutate.
REVOKE ALL ON TABLE audit.events FROM PUBLIC, role_api_public, role_audit_rw, role_submission_rw, role_judging_rw, role_staff_ro;
REVOKE UPDATE, DELETE, TRUNCATE ON ALL TABLES IN SCHEMA audit FROM PUBLIC, role_api_public, role_audit_rw, role_submission_rw, role_judging_rw, role_staff_ro;
GRANT SELECT, INSERT ON ALL TABLES IN SCHEMA audit TO role_api_public, role_audit_rw, role_submission_rw;
GRANT SELECT ON ALL TABLES IN SCHEMA audit TO role_staff_ro;

-- Sequences: id sequences/audit sequence used by INSERT paths.
DO $$
DECLARE r record;
BEGIN
    FOR r IN
        SELECT n.nspname AS schema_name, c.relname AS seq_name
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = ANY (ARRAY[
            'identity','catalog','authoring','submission','judging','game','contest',
            'leaderboard','audit','learning','support','tutor','platform'
        ])
          AND c.relkind = 'S'
    LOOP
        EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %I.%I TO role_api_public, role_submission_rw, role_judging_rw, role_staff_ro', r.schema_name, r.seq_name);
        IF r.schema_name = 'audit' THEN
            EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %I.%I TO role_audit_rw', r.schema_name, r.seq_name);
        END IF;
    END LOOP;
END
$$;

-- SECURITY DEFINER helpers run with search_path='' so runtime roles never need elevated
-- privileges on public.unaccent or CREATE on the audit schema.
CREATE OR REPLACE FUNCTION platform.immutable_unaccent(text)
RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT SECURITY DEFINER SET search_path = ''
AS $$
  SELECT public.unaccent('public.unaccent'::regdictionary, $1);
$$;

CREATE OR REPLACE FUNCTION platform.ensure_audit_partitions(months_ahead INT DEFAULT 3)
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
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

REVOKE ALL ON FUNCTION platform.immutable_unaccent(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION platform.ensure_audit_partitions(INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.immutable_unaccent(text) TO codenavi_app, role_api_public, role_submission_rw, role_judging_rw, role_staff_ro, role_audit_rw;
GRANT EXECUTE ON FUNCTION platform.ensure_audit_partitions(INT) TO codenavi_app, role_api_public, role_submission_rw, role_judging_rw, role_staff_ro, role_audit_rw;

-- V0028/V0029: role-scoped statement timeout and submission flow enqueue/cancel grants.
ALTER ROLE codenavi_app SET statement_timeout = '5s';
GRANT SELECT, INSERT, UPDATE ON TABLE judging.tasks TO role_submission_rw;
GRANT SELECT, UPDATE ON TABLE judging.task_attempts TO role_submission_rw;
