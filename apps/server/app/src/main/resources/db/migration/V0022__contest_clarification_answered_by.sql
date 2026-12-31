-- A13: staff attribution for contest clarifications.
--
-- `contest.clarifications` (V0008:29-39) had no column to record who answered a question, so the
-- API could not return `answeredBy` / `answeredByUid` and web/Android rendered `undefined`.
-- Additive nullable column: legacy rows stay NULL and are treated as "staff attribution unknown".
--
-- Rollback (manual, only if this migration must be reverted before any dependent release):
--   ALTER TABLE contest.clarifications DROP COLUMN IF EXISTS answered_by_uid;
--   DELETE FROM flyway_schema_history WHERE version = '0022';
-- Reverting loses only attribution metadata; questions, answers and timestamps are untouched.
ALTER TABLE contest.clarifications
    ADD COLUMN answered_by_uid BIGINT;

COMMENT ON COLUMN contest.clarifications.answered_by_uid IS
    'A13: staff uid that answered the clarification; NULL for unanswered rows or pre-V0022 rows.';

-- The write path always answers by clarification id; no extra index is needed for reads that
-- already filter by (domain_id, contest_id) or primary key.
