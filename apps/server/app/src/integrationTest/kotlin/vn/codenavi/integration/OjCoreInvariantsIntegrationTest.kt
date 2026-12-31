package vn.codenavi.integration

import org.assertj.core.api.Assertions.assertThat
import org.assertj.core.api.Assertions.assertThatThrownBy
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.jdbc.core.simple.JdbcClient
import vn.codenavi.app.CodeNaviServerApplication
import vn.codenavi.audit.api.AuditPort
import vn.codenavi.authoring.api.AuthoringApi
import vn.codenavi.catalog.api.ProblemReadPort
import vn.codenavi.contest.api.ContestApi
import vn.codenavi.game.api.GameApi
import vn.codenavi.game.service.GameService
import vn.codenavi.identity.api.IdentityApi
import vn.codenavi.judging.api.EnqueueTaskCommand
import vn.codenavi.judging.api.FinalizeOutcome
import vn.codenavi.judging.api.FinalizeTaskResultCommand
import vn.codenavi.judging.api.JudgingApi
import vn.codenavi.leaderboard.api.LeaderboardApi
import vn.codenavi.platform.domain.ConflictError
import vn.codenavi.platform.domain.CryptoDigest
import vn.codenavi.platform.domain.NotFoundError
import vn.codenavi.platform.domain.UuidV7
import vn.codenavi.platform.postgres.PgErrors
import vn.codenavi.submission.api.AdmitSubmissionCommand
import vn.codenavi.submission.api.SubmissionApi
import vn.codenavi.tutor.api.TutorApi
import java.math.BigDecimal
import java.time.Instant
import java.time.LocalDate
import java.util.concurrent.Callable
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors

@SpringBootTest(classes = [CodeNaviServerApplication::class])
class OjCoreInvariantsIntegrationTest : Postgres17IntegrationSupport() {

    @Autowired private lateinit var jdbc: JdbcClient
    @Autowired private lateinit var identityApi: IdentityApi
    @Autowired private lateinit var authoringApi: AuthoringApi
    @Autowired private lateinit var problemReadPort: ProblemReadPort
    @Autowired private lateinit var submissionApi: SubmissionApi
    @Autowired private lateinit var judgingApi: JudgingApi
    @Autowired private lateinit var gameApi: GameApi
    @Autowired private lateinit var gameService: GameService
    @Autowired private lateinit var contestApi: ContestApi
    @Autowired private lateinit var leaderboardApi: LeaderboardApi
    @Autowired private lateinit var auditPort: AuditPort
    @Autowired private lateinit var tutorApi: TutorApi

    @Test
    fun `20 concurrent identical admissions produce exactly 1 record and S5 erasure keeps score intact`() {
        val now = Instant.parse("2027-01-04T03:00:00Z")
        val revId = UuidV7.generate(now)
        val domain = "admit-race-${UuidV7.generate(now)}"
        val cmd = AdmitSubmissionCommand(
            domainId = domain,
            uid = 42L,
            pid = 1,
            revisionId = revId,
            purpose = "submit",
            pillar = "algorithm",
            mode = "stdin_stdout",
            runtimeId = "cpp",
            idempotencyKey = "idem-20-parallel",
            sourceCode = "int main(){return 0;}",
        )

        val pool = Executors.newFixedThreadPool(20)
        val startGate = CountDownLatch(1)
        val futures = (1..20).map {
            pool.submit(Callable {
                startGate.await()
                submissionApi.admit(cmd, now)
            })
        }
        startGate.countDown()
        val results = futures.map { it.get() }
        pool.shutdown()

        assertThat(results.map { it.recordId }.distinct()).hasSize(1)
        assertThat(results.count { !it.replayed }).isEqualTo(1)
        val recordId = results.first().recordId

        // Changed payload with same idempotencyKey -> 409 IDEMPOTENCY_CONFLICT.
        assertThatThrownBy {
            submissionApi.admit(cmd.copy(sourceCode = "int main(){return 1;}"), now)
        }.isInstanceOf(ConflictError::class.java).hasMessageContaining("IDEMPOTENCY_CONFLICT")

        // S5 erasure nulls source_code while preserving record row & history.
        val erased = submissionApi.eraseUserPayloads(domain, 42L, CryptoDigest.sha256Hex("$domain|42"), now)
        assertThat(erased).isEqualTo(1)
        val remainingSource = jdbc.sql("SELECT source_code FROM submission.record_payloads WHERE record_id = :id")
            .param("id", recordId).query(String::class.java).optional().orElse(null)
        assertThat(remainingSource).isNull()
        assertThat(submissionApi.existsById(domain, recordId)).isTrue()
    }

    @Test
    fun `SKIP LOCKED claims 0 duplicates honoring 4-tier priority and single-owner lease blocks stale worker`() {
        val now = Instant.parse("2027-01-04T03:00:00Z")
        val domain = "judge-race-${UuidV7.generate(now)}"
        val revId = UuidV7.generate(now)

        // Admit 1 live contest submission (prio 1) and 1 batch rejudge submission (prio 50).
        val contestSub = submissionApi.admit(
            AdmitSubmissionCommand(domain, 1L, 1, null, revId, "submit", null, "algorithm", "stdin_stdout", "cpp", "k-c", "code"),
            now,
        )
        val rejudgeSub = submissionApi.admit(
            AdmitSubmissionCommand(domain, 2L, 1, null, revId, "rejudge", null, "algorithm", "stdin_stdout", "cpp", "k-r", "code"),
            now,
        )
        // Isolate from other tests sharing the queue: this test owns its capability key.
        val capability = "algo:cpp:$domain"
        val contestTask = judgingApi.enqueueTask(
            EnqueueTaskCommand(domain, contestSub.recordId, 1, 1, capability, "v1", "sha-1", mapOf("p" to 1), now),
        )
        val rejudgeTask = judgingApi.enqueueTask(
            EnqueueTaskCommand(domain, rejudgeSub.recordId, 1, 50, capability, "v1", "sha-1", mapOf("p" to 50), now),
        )

        // When rejudge slot cap is reached (maxAllowedPriority = 10), worker MUST claim priority=1 and ignore priority=50.
        val firstClaim = judgingApi.claimNextTask("w1", capability, "v1", "sha-1", 10, 30, now)
        assertThat(firstClaim).isNotNull
        assertThat(firstClaim!!.taskId).isEqualTo(contestTask)
        assertThat(judgingApi.claimNextTask("w2", capability, "v1", "sha-1", 10, 30, now)).isNull()

        // Allow priority=50 -> claims rejudgeTask.
        val secondClaim = judgingApi.claimNextTask("w2", capability, "v1", "sha-1", 50, 30, now)
        assertThat(secondClaim!!.taskId).isEqualTo(rejudgeTask)

        // A record that moved on must not leave a falsely completed task behind.
        jdbc.sql("UPDATE submission.records SET generation = generation + 1 WHERE id = :id")
            .param("id", rejudgeSub.recordId)
            .update()
        val superseded = judgingApi.finalizeTaskResult(
            FinalizeTaskResultCommand(
                taskId = rejudgeTask, attempt = secondClaim.attempt, leaseHash = secondClaim.leaseHash,
                revisionId = revId, verdict = "AC", score = BigDecimal.ONE, stars = 1,
                publicResult = emptyMap(), privateResult = emptyMap(), now = now,
            ),
        )
        assertThat(superseded).isEqualTo(FinalizeOutcome.STALE_REJECTED)
        val taskStatus = jdbc.sql("SELECT status FROM judging.tasks WHERE id = :id")
            .param("id", rejudgeTask)
            .query(String::class.java)
            .single()
        assertThat(taskStatus).isEqualTo("cancelled")
        val retiredAttempt = jdbc.sql("SELECT outcome FROM judging.task_attempts WHERE task_id = :id AND finished_at IS NOT NULL")
            .param("id", rejudgeTask)
            .query(String::class.java)
            .single()
        assertThat(retiredAttempt).isEqualTo("stale_rejected")

        // Stale lease_hash rejected cleanly without mutating submission.records!
        val staleOutcome = judgingApi.finalizeTaskResult(
            FinalizeTaskResultCommand(
                taskId = contestTask, attempt = firstClaim.attempt, leaseHash = "0".repeat(64),
                revisionId = revId, verdict = "WA", score = BigDecimal.ZERO, stars = 0,
                publicResult = mapOf("passed" to 0), privateResult = mapOf("secret" to "hidden"), now = now,
            ),
        )
        assertThat(staleOutcome).isEqualTo(FinalizeOutcome.STALE_REJECTED)
        val attempts = jdbc.sql("SELECT attempt_no FROM judging.task_attempts WHERE task_id = :id")
            .param("id", contestTask)
            .query(Int::class.javaObjectType)
            .list()
        assertThat(attempts).containsExactly(firstClaim.attempt)
        // A20: claiming a task moves its record lifecycle from queued to running.
        assertThat(submissionApi.findPublicSummary(domain, 1L, contestSub.recordId)!!.lifecycle).isEqualTo("running")

        // Valid single-owner lease finalizes atomically across tasks + records + results + private_results + histories!
        val okOutcome = judgingApi.finalizeTaskResult(
            FinalizeTaskResultCommand(
                taskId = contestTask, attempt = firstClaim.attempt, leaseHash = firstClaim.leaseHash,
                revisionId = revId, verdict = "AC", score = BigDecimal("100.00"), stars = 3,
                publicResult = mapOf("passed" to 10), privateResult = mapOf("secret" to "case-10"), now = now.plusSeconds(1),
            ),
        )
        assertThat(okOutcome).isEqualTo(FinalizeOutcome.ACCEPTED)
        val done = submissionApi.findPublicSummary(domain, 1L, contestSub.recordId)!!
        assertThat(done.lifecycle).isEqualTo("finished")
        assertThat(done.verdict).isEqualTo("AC")
        assertThat(done.generation).isEqualTo(2)
        val histCount = jdbc.sql("SELECT COUNT(*) FROM submission.record_histories WHERE record_id = :id")
            .param("id", contestSub.recordId).query(Int::class.java).single()
        assertThat(histCount).isEqualTo(1)
    }

    @Test
    fun `game crashed hold with refs gt 0 is swept while record-linked hold is kept and hint enforces authorizeProblem`() {
        val now = Instant.parse("2027-01-04T03:00:00Z")
        val domain = "game-test-${UuidV7.generate(now)}"
        val revId = UuidV7.generate(now)

        // Hold #1: crashed (settled=FALSE, refs=1, record_id=NULL) -> MUST be swept!
        gameApi.reserveRun(domain, 10L, "lvl-1", "a".repeat(64), 5, now.minusSeconds(1800))
        // Hold #2: linked to a real admitted submission record (settled=FALSE, refs=1, record_id=sub.recordId) -> MUST survive (Q4)!
        val linkedSub = submissionApi.admit(
            AdmitSubmissionCommand(domain, 10L, 1, null, revId, "submit", null, "algorithm", "stdin_stdout", "cpp", "gk-1", "code"),
            now.minusSeconds(1800),
        )
        val hold2 = gameApi.reserveRun(domain, 10L, "lvl-2", "b".repeat(64), 5, now.minusSeconds(1800))
        jdbc.sql(
            """
            UPDATE game.runs SET record_id = :rid
            WHERE domain_id = :domain AND uid = 10 AND day_key = :day AND level_id = 'lvl-2'
            """.trimIndent(),
        )
            .param("rid", linkedSub.recordId)
            .param("domain", domain)
            .param("day", java.sql.Date.valueOf(hold2.dayKey))
            .update()

        val swept = gameApi.sweepAbandonedHolds(now.minusSeconds(900))
        assertThat(swept).isGreaterThanOrEqualTo(1)
        val remainingLevels = jdbc.sql("SELECT level_id FROM game.runs WHERE domain_id = :domain ORDER BY level_id")
            .param("domain", domain).query(String::class.java).list()
        assertThat(remainingLevels).containsExactly("lvl-2")

        // Hint unlock rejects hidden/non-existent problem (Q7 fix).
        assertThatThrownBy {
            gameService.unlockHint(
                vn.codenavi.platform.domain.Principal(domain, vn.codenavi.platform.domain.UuidV7.generate(now), 10L, "u10", setOf("learner"), "cookie"),
                vn.codenavi.game.dto.GameHintRequest(levelId = 99999, problemId = 99999, tier = "nudge"),
            )
        }.isInstanceOf(NotFoundError::class.java)
    }

    @Test
    fun `authoring publish lock, contest freeze CHECK, standings isolation, oidc expiry, and tutor RAG + cost ledger`() {
        val now = Instant.parse("2027-01-04T03:00:00Z")
        val domain = "full-${UuidV7.generate(now)}"

        // OIDC state expiry enforcement + sweeper
        identityApi.storeOidcState(domain, "state-exp", "n1", "/", -5, now)
        assertThat(identityApi.consumeOidcState(domain, "state-exp", now)).isFalse()
        assertThat(identityApi.sweepExpiredOidcStates(now)).isGreaterThanOrEqualTo(1)

        // Authoring publish + tamper-evident hash chain
        val r1 = authoringApi.createRevision(domain, 1, 1L, "c".repeat(64), mapOf("title" to "P1"), "validated", now)
        val r2 = authoringApi.createRevision(domain, 1, 1L, "d".repeat(64), mapOf("title" to "P1 v2"), "validated", now)
        val p1 = authoringApi.publishRevision(domain, 1, r1, null, 1L, "author", "req-1", "init", now)
        val p2 = authoringApi.publishRevision(domain, 1, r2, p1.controlEpoch, 1L, "author", "req-2", "v2", now.plusSeconds(1))
        assertThat(p2.controlEpoch).isEqualTo(2L)
        val auditRows = auditPort.listRecent(domain, 10)
        assertThat(auditRows).hasSize(2)
        assertThat(auditRows[0].prevHash).isEqualTo(auditRows[1].entryHash)

        // Contest freeze_at CHECK constraint (23514)
        assertThatThrownBy {
            contestApi.createContest(domain, "bad-freeze", "Bad", now, now.plusSeconds(7200), now.plusSeconds(3600), now)
        }.satisfies({ ex -> assertThat(PgErrors.isCheckViolation(ex)).isTrue() })

        val cid = contestApi.createContest(domain, "ok-contest", "OK", now, now.plusSeconds(1800), now.plusSeconds(3600), now)
        leaderboardApi.upsertStanding(domain, cid, "public_frozen", 1L, 1, BigDecimal("100.00"), 120L, now, 1L, now)
        leaderboardApi.upsertStanding(domain, cid, "staff_live", 1L, 2, BigDecimal("200.00"), 240L, now, 2L, now)
        assertThat(leaderboardApi.getStandings(domain, cid, "public_frozen", 10).single().solvedCount).isEqualTo(1)
        assertThat(leaderboardApi.getStandings(domain, cid, "staff_live", 10).single().solvedCount).isEqualTo(2)

        // Vietnamese RAG (diacritic + accent-folded + exact_tokens) + fail-closed tombstones
        val snapId = "snap-${UuidV7.generate(now)}"
        tutorApi.createActiveSnapshot(snapId, System.nanoTime(), "e".repeat(64), now)
        tutorApi.indexChunk(snapId, CryptoDigest.sha256Hex("c1"), "src-1", "rev-1", domain, "algorithm", "public", "Thuật toán tìm đường đi ngắn nhất dùng std::vector", listOf("std::vector"))
        tutorApi.indexChunk(snapId, CryptoDigest.sha256Hex("c2"), "src-2", "rev-1", domain, "algorithm", "public", "Nội dung đã thu hồi không được xuất hiện", emptyList())

        assertThat(tutorApi.searchLexical(domain, "algorithm", listOf("public"), "duong di ngan nhat", null, 5)).hasSize(1)
        assertThat(tutorApi.searchLexical(domain, "algorithm", listOf("public"), "zzz-no-match", "std::vector", 5)).hasSize(1)
        tutorApi.revokeSource(domain, "src-2", "rev-1", 2L, "removed", now)
        assertThat(tutorApi.searchLexical(domain, "algorithm", listOf("public"), "thu hồi", null, 5)).isEmpty()

        // Atomic Cost Ledger (TC-93): cap=1.00, 10 parallel requests of 0.60 -> strictly 1 allowed!
        val day = LocalDate.of(2027, 1, 4)
        val scope = "user:$domain:1"
        tutorApi.ensureDailyBudget(scope, day, BigDecimal("1.000000"), now)
        val pool = Executors.newFixedThreadPool(10)
        val gate = CountDownLatch(1)
        val budgetResults = (1..10).map { i ->
            pool.submit(Callable {
                gate.await()
                tutorApi.reserveBudget(scope, day, "req-$domain-$i", domain, 1L, BigDecimal("0.600000"), now)
            })
        }
        gate.countDown()
        val allowed = budgetResults.count { it.get() }
        pool.shutdown()
        assertThat(allowed).isEqualTo(1)
    }
}
