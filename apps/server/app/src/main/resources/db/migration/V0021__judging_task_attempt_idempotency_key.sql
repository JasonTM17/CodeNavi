-- V0021 (Phase 3 / A20): persist the worker result idempotency key on the attempt row.
--
-- Before this migration the key only lived in memory (`FinalizeTaskResultCommand.idempotencyKey`),
-- so an operator investigating a double-delivered result could not prove which key produced the
-- stored attempt, and `judging.task_attempts` could not distinguish a replay from a re-claim.
--
-- Additive and NULL-safe: historical attempts keep NULL. Bounded to the same 128-character limit
-- the worker HTTP bridge already enforces (`InternalJudgingWorkerController`).
--
-- ROLLBACK (no data loss for in-flight work; the column is write-only metadata):
--   ALTER TABLE judging.task_attempts DROP CONSTRAINT ck_task_attempts_idempotency_key;
--   DROP INDEX IF EXISTS idx_task_attempts_idempotency_key;
--   ALTER TABLE judging.task_attempts DROP COLUMN idempotency_key;
ALTER TABLE judging.task_attempts
    ADD COLUMN idempotency_key TEXT;

ALTER TABLE judging.task_attempts
    ADD CONSTRAINT ck_task_attempts_idempotency_key
    CHECK (idempotency_key IS NULL OR char_length(idempotency_key) BETWEEN 1 AND 128);

CREATE INDEX idx_task_attempts_idempotency_key
    ON judging.task_attempts (task_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;
