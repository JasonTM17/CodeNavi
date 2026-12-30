-- V3 Phase 1 (ARCH-01 / LBUG-02): lease-bound judging input protocol support.
--
-- 1. submission.record_payloads.custom_input already exists (V0005:50-54) with
--    CHECK (octet_length <= 65536). This migration NEVER re-adds that column; it
--    only adds the partial index used by the S5 scrub after a terminal `run`
--    task, so the scrub touches only rows that actually still carry custom input.
-- 2. judging.tasks.manifest_digest stores the approved content manifest SHA-256
--    that the worker must load. learner source/custom input stay OUT of
--    judging.tasks.job_payload and are served only by
--    POST /internal/judging/v1/tasks/{taskId}/input inside a valid lease.
CREATE INDEX IF NOT EXISTS idx_record_payloads_custom_input_scrub
    ON submission.record_payloads (record_id)
    WHERE custom_input IS NOT NULL;

ALTER TABLE judging.tasks
    ADD COLUMN manifest_digest CHAR(64);

ALTER TABLE judging.tasks
    ADD CONSTRAINT ck_tasks_manifest_digest_sha256
    CHECK (manifest_digest IS NULL OR manifest_digest ~ '^[0-9a-f]{64}$');

CREATE INDEX IF NOT EXISTS idx_tasks_manifest_digest
    ON judging.tasks (manifest_digest)
    WHERE manifest_digest IS NOT NULL;
