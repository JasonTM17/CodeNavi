package vn.codenavi.integration

import org.assertj.core.api.Assertions.assertThat
import org.assertj.core.api.Assertions.assertThatThrownBy
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.jdbc.core.simple.JdbcClient
import vn.codenavi.app.CodeNaviServerApplication
import vn.codenavi.catalog.api.ProblemReadPort
import vn.codenavi.catalog.api.SeedProblemCommand
import vn.codenavi.game.api.GameApi
import vn.codenavi.game.service.GameService
import vn.codenavi.judging.api.EnqueueTaskCommand
import vn.codenavi.judging.api.FinalizeOutcome
import vn.codenavi.judging.api.FinalizeTaskResultCommand
import vn.codenavi.judging.api.JudgingApi
import vn.codenavi.platform.domain.ConflictError
import vn.codenavi.platform.domain.RateLimitedError
import vn.codenavi.platform.domain.UuidV7
import vn.codenavi.submission.api.AdmitSubmissionCommand
import vn.codenavi.submission.api.SubmissionApi
import java.math.BigDecimal
import java.time.Instant
import java.util.concurrent.Callable
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors

/**
 * Deep real PostgreSQL 17 integration tests for Phases 37 (TC-37), 38 (TC-38), and 39 (TC-39).
 */
@SpringBootTest(classes = [CodeNaviServerApplication::class])
class Wave2AdmissionLeaseGameIntegrationTest : Postgres17IntegrationSupport() {

    @Autowired private lateinit var jdbc: JdbcClient
    @Autowired private lateinit var problemReadPort: ProblemReadPort
    @Autowired private lateinit var submissionApi: SubmissionApi
    @Autowired private lateinit var judgingApi: JudgingApi
    @Autowired private lateinit var gameApi: GameApi
    @Autowired private lateinit var gameService: GameService

    @Test
    fun `TC-37 lost-response replay succeeds even at user active cap and changed payload conflicts 409`() {
        val now = Instant.parse("2027-01-04T03:00:00Z")
        val revId = UuidV7.generate(now)
        val domain = "tc37-${UuidV7.generate(now)}"
        val cmd = AdmitSubmissionCommand(
            domainId = domain, uid = 77L, pid = 1, revisionId = revId,
            purpose = "submit", pillar = "algorithm", mode = "stdin_stdout", runtimeId = "cpp",
            idempotencyKey = "key-cap-1", sourceCode = "int main(){return 0;}", perUserActiveCap = 1,
        )

        val first = submissionApi.admit(cmd, now)
        assertThat(first.replayed).isFalse()

        // Replay of the EXACT same key/payload after simulated lost response MUST succeed even though cap=1 is full!
        val replay = submissionApi.admit(cmd, now.plusSeconds(1))
        assertThat(replay.recordId).isEqualTo(first.recordId)
        assertThat(replay.replayed).isTrue()

        // Distinct key while cap=1 is full -> 429 ACTIVE_SUBMISSION_LIMIT.
        assertThatThrownBy {
            submissionApi.admit(cmd.copy(idempotencyKey = "key-cap-2"), now.plusSeconds(2))
        }.isInstanceOf(RateLimitedError::class.java).hasMessageContaining("ACTIVE_SUBMISSION_LIMIT")

        // Same key with changed revisionId -> 409 IDEMPOTENCY_CONFLICT.
        assertThatThrownBy {
            submissionApi.admit(cmd.copy(revisionId = UuidV7.generate(now.plusSeconds(3))), now.plusSeconds(3))
        }.isInstanceOf(ConflictError::class.java).hasMessageContaining("IDEMPOTENCY_CONFLICT")

        // Unauthorized draft level check BEFORE quota hold consumes 0 daily game quota (Phase 37/39).
        assertThatThrownBy {
            gameService.reserveRun(
                vn.codenavi.platform.domain.Principal(domain, vn.codenavi.platform.domain.UuidV7.generate(now), 77L, "u77", setOf("learner"), "cookie"),
                vn.codenavi.game.dto.GameRunRequest(levelId = 88888, problemId = 88888, topology = "{\"nodes\":[]}"),
            )
        }.isInstanceOf(vn.codenavi.platform.domain.NotFoundError::class.java)
        val holdsForUnauthorized = jdbc.sql("SELECT COUNT(*) FROM game.runs WHERE domain_id = :d AND uid = 77")
            .param("d", domain).query(Int::class.java).single()
        assertThat(holdsForUnauthorized).isZero()
    }

    @Test
    fun `TC-38 worker A expires, B reclaims and finalizes AC, A returns late WA rejected, cancel races and rejudge provenance`() {
        val now = Instant.parse("2027-01-04T03:00:00Z")
        val rev1 = UuidV7.generate(now)
        val rev2 = UuidV7.generate(now.plusSeconds(10))
        val domain = "tc38-${UuidV7.generate(now)}"

        // Interleaving 1: Worker A claims (attempt 1), renews, expires, Worker B reclaims (attempt 2), B finalizes AC, A late WA rejected.
        val sub1 = submissionApi.admit(
            AdmitSubmissionCommand(domain, 1L, 1, null, rev1, "submit", null, "algorithm", "stdin_stdout", "cpp", "k-reclaim", "code"),
            now,
        )
        // Domain-scoped capability isolates this test from other rows in the shared queue.
        val capability = "algo:cpp:$domain"
        val task1 = judgingApi.enqueueTask(
            EnqueueTaskCommand(domain, sub1.recordId, 1, 5, capability, "v1", "sha-1", emptyMap(), now),
        )
        val claimA = judgingApi.claimNextTask("worker-A", capability, "v1", "sha-1", 10, 30, now)!!
        assertThat(claimA.attempt).isEqualTo(1)

        // Active owner renews lease cleanly.
        val renewedUntil = judgingApi.renewLease(task1, claimA.attempt, claimA.leaseHash, 60, now.plusSeconds(10))
        assertThat(renewedUntil).isEqualTo(now.plusSeconds(70))
        // Wrong leaseHash cannot renew.
        assertThat(judgingApi.renewLease(task1, claimA.attempt, "0".repeat(64), 60, now.plusSeconds(11))).isNull()

        // After renewed lease expires at +70s, Worker B reclaims (attempt 2).
        val claimB = judgingApi.reclaimExpiredLease(task1, "worker-B", 30, now.plusSeconds(71))!!
        assertThat(claimB.attempt).isEqualTo(2)
        assertThat(claimB.leaseHash).isNotEqualTo(claimA.leaseHash)

        // Worker B finalizes AC -> ACCEPTED.
        val bOutcome = judgingApi.finalizeTaskResult(
            FinalizeTaskResultCommand(task1, claimB.attempt, claimB.leaseHash, rev1, "AC", BigDecimal("100.00"), 3, mapOf("ok" to true), emptyMap(), now.plusSeconds(75)),
        )
        assertThat(bOutcome).isEqualTo(FinalizeOutcome.ACCEPTED)

        // Worker A arrives late with WA -> STALE_REJECTED; final state stays AC with 1 history row.
        val aLate = judgingApi.finalizeTaskResult(
            FinalizeTaskResultCommand(task1, claimA.attempt, claimA.leaseHash, rev1, "WA", BigDecimal.ZERO, 0, emptyMap(), emptyMap(), now.plusSeconds(76)),
        )
        assertThat(aLate).isEqualTo(FinalizeOutcome.STALE_REJECTED)
        val afterA = submissionApi.findPublicSummary(domain, 1L, sub1.recordId)!!
        assertThat(afterA.verdict).isEqualTo("AC")
        assertThat(afterA.score).isEqualByComparingTo("100.00")

        // Late cancel on already finished task returns false and preserves finished state.
        assertThat(judgingApi.cancelTask(task1, now.plusSeconds(77))).isFalse()
        assertThat(submissionApi.findPublicSummary(domain, 1L, sub1.recordId)!!.lifecycle).isEqualTo("finished")

        // Rejudge onto rev2 creates new generation preserving prior record_histories row.
        val rejudgeGen = submissionApi.prepareRejudge(domain, sub1.recordId, rev2, now.plusSeconds(80))!!
        assertThat(rejudgeGen).isGreaterThan(afterA.generation)
        val taskRejudge = judgingApi.enqueueTask(
            EnqueueTaskCommand(domain, sub1.recordId, rejudgeGen, 50, capability, "v1", "sha-1", emptyMap(), now.plusSeconds(80)),
        )
        val claimR = judgingApi.claimNextTask("worker-R", capability, "v1", "sha-1", 50, 30, now.plusSeconds(81))!!
        assertThat(
            judgingApi.finalizeTaskResult(
                FinalizeTaskResultCommand(taskRejudge, claimR.attempt, claimR.leaseHash, rev2, "WA", BigDecimal.ZERO, 0, emptyMap(), emptyMap(), now.plusSeconds(82)),
            ),
        ).isEqualTo(FinalizeOutcome.ACCEPTED)
        val histRows = jdbc.sql("SELECT COUNT(*) FROM submission.record_histories WHERE record_id = :id")
            .param("id", sub1.recordId).query(Int::class.java).single()
        assertThat(histRows).isEqualTo(2)

        // Interleaving 2: Cancel wins before finalize -> late finalize STALE_REJECTED and record stays cancelled.
        val sub2 = submissionApi.admit(
            AdmitSubmissionCommand(domain, 2L, 1, null, rev1, "submit", null, "algorithm", "stdin_stdout", "cpp", "k-cancel", "code"),
            now,
        )
        val task2 = judgingApi.enqueueTask(
            EnqueueTaskCommand(domain, sub2.recordId, 1, 5, capability, "v1", "sha-1", emptyMap(), now),
        )
        val claimC = judgingApi.claimNextTask("worker-C", capability, "v1", "sha-1", 10, 30, now)!!
        assertThat(judgingApi.cancelTask(task2, now.plusSeconds(5))).isTrue()
        assertThat(
            judgingApi.finalizeTaskResult(
                FinalizeTaskResultCommand(task2, claimC.attempt, claimC.leaseHash, rev1, "AC", BigDecimal("100.00"), 3, emptyMap(), emptyMap(), now.plusSeconds(6)),
            ),
        ).isEqualTo(FinalizeOutcome.STALE_REJECTED)
        assertThat(submissionApi.findPublicSummary(domain, 2L, sub2.recordId)!!.lifecycle).isEqualTo("cancelled")
    }

    @Test
    fun `TC-39 daily quota race, VN timezone rollover, solution hint cap, and idempotent rebuild after AC to WA rejudge`() {
        val domain = "tc39-${UuidV7.generate()}"
        val rev1 = UuidV7.generate()
        val rev2 = UuidV7.generate()

        // 1. Two-tab concurrent race on last daily slot (dailyLimit=1) -> strictly 1 succeeds, 1 rate-limited.
        val vnLate = Instant.parse("2027-01-03T16:59:59Z") // 2027-01-03 23:59:59 +07:00
        val pool = Executors.newFixedThreadPool(2)
        val gate = CountDownLatch(1)
        val futures = listOf("a".repeat(64), "b".repeat(64)).mapIndexed { i, digest ->
            pool.submit(Callable {
                gate.await()
                runCatching { gameApi.reserveRun(domain, 99L, "lvl-$i", digest, dailyLimit = 1, now = vnLate) }
            })
        }
        gate.countDown()
        val raceResults = futures.map { it.get() }
        pool.shutdown()
        assertThat(raceResults.count { it.isSuccess }).isEqualTo(1)
        assertThat(raceResults.single { it.isFailure }.exceptionOrNull()).isInstanceOf(RateLimitedError::class.java)

        // 2. One second later (00:00:00 +07:00 -> new VN day 2027-01-04) budget resets cleanly!
        val vnNextDay = Instant.parse("2027-01-03T17:00:00Z")
        val nextDayHold = gameApi.reserveRun(domain, 99L, "lvl-0", "a".repeat(64), dailyLimit = 1, now = vnNextDay)
        assertThat(nextDayHold.dayKey.toString()).isEqualTo("2027-01-04")

        // 3. Same designDigest across distinct levelIds does not collide (unique key includes level_id).
        val dSame = "c".repeat(64)
        gameApi.reserveRun(domain, 100L, "lvl-1", dSame, dailyLimit = 5, now = vnNextDay)
        gameApi.reserveRun(domain, 100L, "lvl-2", dSame, dailyLimit = 5, now = vnNextDay)

        // 4. Deterministic progression rebuild: AC (3 stars) in two pillars, hint tier 3 caps pid=41 at 1 star,
        //    rebuilding twice is identical, then rejudge AC -> WA drops pid=1 stars to 0 with zero drift.
        problemReadPort.upsertFromSeed(
            SeedProblemCommand(
                domainId = domain, docId = 41, slug = "sd-41", pillar = "sysdesign",
                mode = "system_design", difficulty = "easy", title = "SD 41",
                tags = emptyList(), activeRevisionId = rev1, visibility = "published", sortKey = 41, metadata = emptyMap(),
            ),
            vnNextDay,
        )
        val algoSub = submissionApi.admit(
            AdmitSubmissionCommand(domain, 55L, 1, null, rev1, "submit", null, "algorithm", "stdin_stdout", "cpp", "p39-a", "code"),
            vnNextDay,
        )
        submissionApi.finalizeRecord(
            vn.codenavi.submission.api.FinalizeRecordCommand(domain, algoSub.recordId, 1, rev1, "AC", BigDecimal("100.00"), 3, emptyMap(), emptyMap(), vnNextDay.plusSeconds(1)),
        )
        val sdSub = submissionApi.admit(
            AdmitSubmissionCommand(domain, 55L, 41, null, rev1, "submit", null, "sysdesign", "system_design", "sysdesign_sim", "p39-s", "{}"),
            vnNextDay,
        )
        submissionApi.finalizeRecord(
            vn.codenavi.submission.api.FinalizeRecordCommand(domain, sdSub.recordId, 1, rev1, "AC", BigDecimal("100.00"), 3, emptyMap(), emptyMap(), vnNextDay.plusSeconds(1)),
        )
        // Solution hint unlocked for level 41 caps its stars from 3 -> 1 without changing algorithm pillar.
        gameApi.unlockHint(domain, 55L, "41", 3, now = vnNextDay)

        val rebuilt1 = gameService.rebuildProgression(domain, 55L)
        val rebuilt2 = gameService.rebuildProgression(domain, 55L)
        assertThat(rebuilt1).isEqualTo(rebuilt2)
        assertThat(rebuilt1.starsByPillar["algorithm"]).isEqualTo(3)
        assertThat(rebuilt1.starsByPillar["sysdesign"]).isEqualTo(1)
        assertThat(rebuilt1.totalStars).isEqualTo(4)

        // Rejudge algorithm submission AC -> WA: rebuilt total drops from 4 -> 1; sysdesign untouched!
        val gen2 = submissionApi.prepareRejudge(domain, algoSub.recordId, rev2, vnNextDay.plusSeconds(5))!!
        submissionApi.finalizeRecord(
            vn.codenavi.submission.api.FinalizeRecordCommand(domain, algoSub.recordId, gen2, rev2, "WA", BigDecimal.ZERO, 0, emptyMap(), emptyMap(), vnNextDay.plusSeconds(6)),
        )
        val rebuiltAfter = gameService.rebuildProgression(domain, 55L)
        assertThat(rebuiltAfter.starsByPillar["algorithm"]).isNull()
        assertThat(rebuiltAfter.starsByPillar["sysdesign"]).isEqualTo(1)
        assertThat(rebuiltAfter.totalStars).isEqualTo(1)
    }
}
