-- A21: `setRuntimeFlag` uses INSERT ... ON CONFLICT, which needs INSERT privilege in addition to
-- the SELECT/UPDATE granted by V0019:52. Without INSERT the tutor kill-switch silently failed for
-- the `codenavi_app` role (an INSERT denied before the conflict branch could run).
--
-- Rollback (manual, only if this migration must be reverted before any dependent release):
--   REVOKE INSERT ON tutor.runtime_flags FROM codenavi_app;
--   DELETE FROM flyway_schema_history WHERE version = '0024';
-- Revoking only removes the flag-write capability; existing flag rows are untouched.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'codenavi_app') THEN
        GRANT SELECT, INSERT, UPDATE ON tutor.runtime_flags TO codenavi_app;
    END IF;
END
$$;
