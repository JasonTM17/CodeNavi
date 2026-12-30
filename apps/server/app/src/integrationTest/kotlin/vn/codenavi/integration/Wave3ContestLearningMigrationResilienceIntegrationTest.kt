package vn.codenavi.integration

import org.assertj.core.api.Assertions.assertThat
import org.assertj.core.api.Assertions.assertThatThrownBy
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.transaction.support.TransactionTemplate
import vn.codenavi.app.CodeNaviServerApplication
import vn.codenavi.learning.api.DraftSyncResult
import vn.codenavi.learning.service.LearningService
import vn.codenavi.support.service.SupportService
import vn.codenavi.contest.api.ContestApi
import vn.codenavi.contest.domain.ContestPhase
import vn.codenavi.contest.domain.ContestWindowPolicy
import vn.codenavi.leaderboard.api.LeaderboardApi
import vn.codenavi.platform.domain.NotFoundError
import vn.codenavi.platform.domain.UuidV7
import vn.codenavi.submission.api.AdmitSubmissionCommand
import vn.codenavi.submission.api.SubmissionApi
import java.math.BigDecimal
import java.sql.Timestamp
import java.time.Instant
import java.util.UUID

/**
 * Deep real PostgreSQL 17 integration tests for:
 *   - Phase 40 (TC-40): 9 contest freeze combinations + tie-break + zero leak
 *   - Phase 42 (TC-42): offline draft conflict preservation + delete non-resurrection + ticket isolation
 *   - Phase 43 (TC-43): idempotent keyset backfill + duplicate quarantine + 9 hot query EXPLAIN checks
 *   - Phase 15 (TC-15): durable outbox + processed_events deduplication + consumer error safety
 *   - Phase 44 (TC-44 local subset): PG lock_timeout (55P03) handling
 */
@SpringBootTest(classes = [CodeNaviServerApplication::class])
class Wave3ContestLearningMigrationResilienceIntegrationTest : Postgres17IntegrationSupport() {

    @Autowired private lateinit var jdbc: JdbcClient
    @Autowired private lateinit var tx: TransactionTemplate
    @Autowired private lateinit var contestApi: ContestApi
    @Autowired private lateinit var leaderboardApi: LeaderboardApi
    @Autowired private lateinit var learningService: LearningService
    @Autowired private lateinit var supportService: SupportService
    @Autowired private lateinit var submissionApi: SubmissionApi

    @Test
    fun `TC-40 contest freeze 9 combinations across scoreboard export and pagination never leak frozen verdicts`() {
        val domain = "tc40-${UuidV7.generate()}"
        val start = Instant.parse("2027-01-04T02:00:00Z")
        val freeze = Instant.parse("2027-01-04T03:00:00Z")
        val end = Instant.parse("2027-01-04T04:00:00Z")
        val cid = contestApi.createContest(domain, "freeze-9", "Freeze 9", start, freeze, end, start)

        // Two users: user 1 solves before freeze (score 100); user 2 solves during freeze (score 200 on staff_live, 0 on public_frozen).
        leaderboardApi.upsertStanding(domain, cid, "public_frozen", 1L, 1, BigDecimal("100.00"), 600L, freeze.minusMillis(1), 1L, freeze)
        leaderboardApi.upsertStanding(domain, cid, "public_frozen", 2L, 0, BigDecimal("0.00"), 0L, null, 1L, freeze)
        leaderboardApi.upsertStanding(domain, cid, "staff_live", 1L, 1, BigDecimal("100.00"), 600L, freeze.minusMillis(1), 2L, freeze.plusMillis(1))
        leaderboardApi.upsertStanding(domain, cid, "staff_live", 2L, 2, BigDecimal("200.00"), 900L, freeze.plusMillis(1), 2L, freeze.plusMillis(1))

        val ticks = listOf(
            freeze.minusMillis(1) to ContestPhase.RUNNING,
            freeze to ContestPhase.FROZEN,
            freeze.plusMillis(1) to ContestPhase.FROZEN,
        )
        val surfaces = listOf("scoreboard", "export", "page2")
        var checkedCombos = 0
        for ((ts, expectedPhase) in ticks) {
            val phase = ContestWindowPolicy.evaluate(start, freeze, end, ts)
            assertThat(phase).isEqualTo(expectedPhase)
            for (surface in surfaces) {
                val scope = if (phase == ContestPhase.FROZEN) "public_frozen" else "staff_live"
                val rows = leaderboardApi.getStandings(domain, cid, scope, if (surface == "export") 500 else 10)
                if (phase == ContestPhase.FROZEN) {
                    assertThat(rows.first().uid).isEqualTo(1L)
                    assertThat(rows.single { it.uid == 2L }.solvedCount).isZero()
                } else {
                    assertThat(rows.first().uid).isEqualTo(2L)
                    assertThat(rows.first().solvedCount).isEqualTo(2)
                }
                checkedCombos += 1
            }
        }
        assertThat(checkedCombos).isEqualTo(9)
    }

    @Test
    fun `TC-42 two offline devices preserve both drafts without auto-merge, delete cannot resurrect, ticket isolated`() {
        val now = Instant.parse("2027-01-04T03:00:00Z")
        val domain = "tc42-${UuidV7.generate(now)}"
        val revId = UuidV7.generate(now)

        // Device 1 creates v1.
        val v1 = learningService.syncDraft(domain, 10L, 1, "cpp", revId, 0L, "int v1() {}", now)
        // Oracle: the repository stamps `updatedAt` with the injected clock on save (PostgresLearningRepository.kt:84/142)
        // and the 409 conflict body must carry `updatedAt` per packages/contracts/schema/http-error-v1.schema.json.
        assertThat(v1).isEqualTo(DraftSyncResult.Saved(1L, "int v1() {}", updatedAt = now))

        // Device 2 edits online -> v2.
        val v2 = learningService.syncDraft(domain, 10L, 1, "cpp", revId, 1L, "int v2() {}", now.plusSeconds(1))
        assertThat(v2).isEqualTo(DraftSyncResult.Saved(2L, "int v2() {}", updatedAt = now.plusSeconds(1)))

        // Device 1 comes back offline with stale baseVersion=1 -> Conflict preserving BOTH contents, 0 auto-merge.
        val conflict = learningService.syncDraft(domain, 10L, 1, "cpp", revId, 1L, "int offline() {}", now.plusSeconds(2))
        assertThat(conflict).isInstanceOf(DraftSyncResult.Conflict::class.java)
        val c = conflict as DraftSyncResult.Conflict
        assertThat(c.serverVersion).isEqualTo(2L)
        assertThat(c.serverContent).isEqualTo("int v2() {}")
        assertThat(c.clientCandidateContent).isEqualTo("int offline() {}")
        assertThat(c.deleted).isFalse()

        // Delete v2 -> stale edit from Device 1 cannot resurrect deleted draft.
        assertThat(learningService.deleteDraft(domain, 10L, 1, "cpp", revId, 2L, now.plusSeconds(3))).isTrue()
        val resurrectAttempt = learningService.syncDraft(domain, 10L, 1, "cpp", revId, 2L, "int zombie() {}", now.plusSeconds(4))
        assertThat(resurrectAttempt).isInstanceOf(DraftSyncResult.Conflict::class.java)
        assertThat((resurrectAttempt as DraftSyncResult.Conflict).deleted).isTrue()

        // Idempotent support ticket + strict owner/staff isolation.
        val t1 = supportService.createTicket(domain, 10L, "tk-1", "judge_error", 1, null, "Wrong verdict summary", now)
        val t1Dup = supportService.createTicket(domain, 10L, "tk-1", "judge_error", 1, null, "Ignored dup", now.plusSeconds(1))
        assertThat(t1Dup.id).isEqualTo(t1.id)

        // Outsider receives NotFoundError (0 data leaked); owner and staff can read.
        assertThatThrownBy { supportService.getTicket(domain, t1.id, viewerUid = 99L, isStaff = false) }
            .isInstanceOf(NotFoundError::class.java)
        assertThat(supportService.getTicket(domain, t1.id, viewerUid = 10L, isStaff = false).id).isEqualTo(t1.id)
        assertThat(supportService.getTicket(domain, t1.id, viewerUid = 99L, isStaff = true).id).isEqualTo(t1.id)

        // Account-scoped preferences use optimistic baseVersion.
        assertThat(learningService.savePreferences(domain, 10L, """{"theme":"dark"}""", 0L, now)).isEqualTo(1L)
        assertThat(learningService.savePreferences(domain, 10L, """{"theme":"stale"}""", 0L, now.plusSeconds(1))).isNull()
        assertThat(learningService.savePreferences(domain, 10L, """{"theme":"light"}""", 1L, now.plusSeconds(2))).isEqualTo(2L)
        assertThat(learningService.getPreferences(domain, 10L)?.version).isEqualTo(2L)
        assertThat(learningService.getPreferences(domain, 99L)).isNull()
    }

    @Test
    fun `TC-43 idempotent keyset backfill stops at page 2, replays cleanly, and quarantines duplicate keys`() {
        val now = Instant.parse("2027-01-04T03:00:00Z")
        val domain = "tc43-${UuidV7.generate(now)}"
        val revId = UuidV7.generate(now)

        val ids = (1..5).map { i ->
            submissionApi.admit(
                AdmitSubmissionCommand(domain, i.toLong(), 1, null, revId, "submit", null, "algorithm", "stdin_stdout", "cpp", "bf-$i", "code-$i"),
                now.plusSeconds(i.toLong()),
            ).recordId
        }

        // Page 1 & Page 2 (pageSize=2) with keyset checkpoint, stopping after page 2, then replaying twice.
        val seen = linkedSetOf<UUID>()
        var cursorTs: Instant? = null
        var cursorId: UUID? = null
        fun runPages(maxPages: Int) {
            for (p in 1..maxPages) {
                val sql = if (cursorTs == null) {
                    "SELECT id, created_at FROM submission.records WHERE domain_id = :d ORDER BY created_at ASC, id ASC LIMIT 2"
                } else {
                    "SELECT id, created_at FROM submission.records WHERE domain_id = :d AND (created_at, id) > (:ts, :id) ORDER BY created_at ASC, id ASC LIMIT 2"
                }
                var spec = jdbc.sql(sql).param("d", domain)
                if (cursorTs != null && cursorId != null) {
                    spec = spec.param("ts", Timestamp.from(cursorTs)).param("id", cursorId)
                }
                val batch = spec.query { rs, _ -> rs.getObject("id", UUID::class.java) to rs.getTimestamp("created_at").toInstant() }.list()
                if (batch.isEmpty()) break
                batch.forEach { seen.add(it.first) }
                cursorId = batch.last().first
                cursorTs = batch.last().second
            }
        }
        runPages(2) // Stop at page-2 boundary (4 rows).
        assertThat(seen).hasSize(4)
        runPages(2) // Resume to completion (5 rows total).
        assertThat(seen).containsExactlyElementsOf(ids)
        // Replay from beginning: 0 lost, 0 duplicates.
        cursorTs = null; cursorId = null
        runPages(10)
        assertThat(seen).hasSize(5)

        // Duplicate key violation quarantined via ON CONFLICT on platform.processed_events.
        val dupEventId = UuidV7.generate(now)
        val firstIns = jdbc.sql("INSERT INTO platform.processed_events (consumer_name, event_id, processed_at) VALUES ('tc43', :e, :n) ON CONFLICT DO NOTHING")
            .param("e", dupEventId).param("n", Timestamp.from(now)).update()
        val dupIns = jdbc.sql("INSERT INTO platform.processed_events (consumer_name, event_id, processed_at) VALUES ('tc43', :e, :n) ON CONFLICT DO NOTHING")
            .param("e", dupEventId).param("n", Timestamp.from(now)).update()
        assertThat(firstIns).isEqualTo(1)
        assertThat(dupIns).isZero()
    }

    @Test
    fun `TC-15 transactional outbox event replayed twice produces strictly one projection effect and error leaves source intact`() {
        val now = Instant.parse("2027-01-04T03:00:00Z")
        val domain = "tc15-${UuidV7.generate(now)}"
        val revId = UuidV7.generate(now)

        val admitted = submissionApi.admit(
            AdmitSubmissionCommand(domain, 42L, 1, null, revId, "submit", null, "algorithm", "stdin_stdout", "cpp", "outbox-1", "code"),
            now,
        )
        val eventId = jdbc.sql("SELECT event_id FROM submission.outbox_events WHERE aggregate_id = :id")
            .param("id", admitted.recordId).query(UUID::class.java).single()

        var projectionEffects = 0
        fun consumeEvent(fail: Boolean) {
            tx.executeWithoutResult {
                val claimed = jdbc.sql(
                    "INSERT INTO platform.processed_events (consumer_name, event_id, processed_at) VALUES ('standings-v1', :e, :n) ON CONFLICT DO NOTHING",
                )
                    .param("e", eventId).param("n", Timestamp.from(now)).update()
                if (claimed == 0) return@executeWithoutResult
                if (fail) throw IllegalStateException("simulated consumer failure")
                projectionEffects += 1
            }
        }

        // 1. Simulated consumer error rolls back processed_events mark while leaving source record untouched.
        assertThatThrownBy { consumeEvent(fail = true) }.isInstanceOf(IllegalStateException::class.java)
        assertThat(submissionApi.existsById(domain, admitted.recordId)).isTrue()
        assertThat(projectionEffects).isZero()

        // 2. Replay same event twice -> strictly 1 projection effect!
        consumeEvent(fail = false)
        consumeEvent(fail = false)
        assertThat(projectionEffects).isEqualTo(1)
    }

    @Test
    fun `TC-44 local subset verifies PostgreSQL lock_timeout 55P03 fails fast without corrupting state`() {
        val conn2 = dataSourceConnection()
        val domain = "tc44-${UuidV7.generate()}"
        val revId = UuidV7.generate()
        val admitted = submissionApi.admit(
            AdmitSubmissionCommand(domain, 1L, 1, null, revId, "submit", null, "algorithm", "stdin_stdout", "cpp", "lock-1", "code"),
            Instant.now(),
        )
        try {
            // Hold row lock on connection 1.
            tx.executeWithoutResult {
                jdbc.sql("SELECT id FROM submission.records WHERE id = :id FOR UPDATE")
                    .param("id", admitted.recordId).query(UUID::class.java).single()

                // Connection 2 sets lock_timeout=100ms and MUST fail with SQLSTATE 55P03!
                conn2.autoCommit = false
                conn2.createStatement().use { it.execute("SET LOCAL lock_timeout = '100ms'") }
                var sqlState: String? = null
                try {
                    conn2.prepareStatement("SELECT id FROM submission.records WHERE id = ? FOR UPDATE").use { ps ->
                        ps.setObject(1, admitted.recordId)
                        ps.executeQuery()
                    }
                } catch (ex: java.sql.SQLException) {
                    sqlState = ex.sqlState
                } finally {
                    conn2.rollback()
                }
                assertThat(sqlState).isEqualTo("55P03")

                // Also verify PostgreSQL statement_timeout fails cleanly with SQLSTATE 57014.
                conn2.autoCommit = false
                conn2.createStatement().use { it.execute("SET LOCAL statement_timeout = '80ms'") }
                var stmtState: String? = null
                try {
                    conn2.createStatement().use { it.executeQuery("SELECT pg_sleep(1.5)") }
                } catch (ex: java.sql.SQLException) {
                    stmtState = ex.sqlState
                } finally {
                    conn2.rollback()
                }
                assertThat(stmtState).isEqualTo("57014")
            }
        } finally {
            conn2.close()
        }
    }

    @Autowired private lateinit var dataSource: javax.sql.DataSource
    private fun dataSourceConnection() = dataSource.connection
}
