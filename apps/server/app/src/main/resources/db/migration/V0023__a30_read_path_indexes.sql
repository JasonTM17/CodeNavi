-- A30: indexes the read paths needed but no migration provided.
--
-- 1. ACM/OI contest standings were ordered by an index that only fits the OI shape
--    (`total_score DESC, solved_count DESC`). The ACM read orders by
--    `solved_count DESC, penalty_sec ASC, last_ac_at ASC, uid ASC`, so every scoreboard read
--    re-sorted in memory. The OI index (idx_contest_standings_rank) stays for `scoring = 'oi'`.
-- 2. `bestStarsByProblem` / `bestStarsByPillarAndProblem` filter
--    `(domain_id, uid, purpose='submit', lifecycle='finished', verdict='AC')`; the only
--    (domain_id, uid, ...) index (idx_records_history_cursor) cannot apply those predicates.
-- 3. `weeklyBestStars` filters domain + created_at window + the same AC predicates; the existing
--    idx_records_game_weekly partial index does not include `verdict = 'AC'`.
-- 4. Revision digest lookups have no index on `authoring.revisions.content_digest`.
--
-- Rollback (manual, only if this migration must be reverted before any dependent release):
--   DROP INDEX IF EXISTS leaderboard.idx_contest_standings_acm;
--   DROP INDEX IF EXISTS submission.idx_records_user_best_stars;
--   DROP INDEX IF EXISTS submission.idx_records_weekly_ac;
--   DROP INDEX IF EXISTS authoring.idx_authoring_revisions_digest;
--   DELETE FROM flyway_schema_history WHERE version = '0023';
-- All statements are additive (index-only); no row data is read, rewritten or dropped.
CREATE INDEX IF NOT EXISTS idx_contest_standings_acm
    ON leaderboard.contest_standings (
        domain_id, contest_id, view_scope,
        solved_count DESC, penalty_sec ASC, last_ac_at ASC, uid ASC
    );

CREATE INDEX IF NOT EXISTS idx_records_user_best_stars
    ON submission.records (domain_id, uid, pid)
    INCLUDE (stars, verdict)
    WHERE purpose = 'submit' AND lifecycle = 'finished' AND verdict = 'AC';

CREATE INDEX IF NOT EXISTS idx_records_weekly_ac
    ON submission.records (domain_id, created_at ASC)
    INCLUDE (uid, pid, stars)
    WHERE purpose = 'submit' AND lifecycle = 'finished' AND verdict = 'AC';

CREATE INDEX IF NOT EXISTS idx_authoring_revisions_digest
    ON authoring.revisions (domain_id, content_digest);
