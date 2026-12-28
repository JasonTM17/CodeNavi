-- Zero-trust DB group roles enforcing ADR 0015 v2 (#3, #9, #11)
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

-- Lock down hidden testcase private results from public API role
REVOKE ALL ON submission.record_private_results FROM PUBLIC, role_api_public;
GRANT USAGE ON SCHEMA catalog, submission TO role_api_public;
GRANT SELECT ON catalog.problems, submission.records, submission.record_results TO role_api_public;

GRANT USAGE ON SCHEMA submission TO role_submission_rw;
GRANT SELECT, INSERT, UPDATE ON submission.records, submission.record_payloads, submission.record_results,
    submission.record_histories, submission.rejudge_batches, submission.operations, submission.outbox_events
    TO role_submission_rw;
REVOKE ALL ON submission.record_private_results FROM role_submission_rw;
GRANT INSERT ON submission.record_private_results TO role_submission_rw;

GRANT USAGE ON SCHEMA judging, submission TO role_judging_rw;
GRANT SELECT, INSERT, UPDATE ON judging.tasks, judging.task_attempts, judging.executor_capabilities TO role_judging_rw;
GRANT SELECT, INSERT ON submission.record_private_results TO role_judging_rw;

GRANT USAGE ON SCHEMA submission, audit, leaderboard TO role_staff_ro;
GRANT SELECT ON submission.records, submission.record_results, submission.record_private_results,
    audit.events, leaderboard.contest_standings TO role_staff_ro;

-- Append-only tamper-evident audit log enforced at PostgreSQL engine level
REVOKE UPDATE, DELETE, TRUNCATE ON audit.events FROM PUBLIC, role_audit_rw;
GRANT USAGE ON SCHEMA audit TO role_audit_rw;
GRANT INSERT, SELECT ON audit.events TO role_audit_rw;
