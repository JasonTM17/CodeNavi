package vn.codenavi.integration

import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.jdbc.core.simple.JdbcClient
import vn.codenavi.app.CodeNaviServerApplication
import vn.codenavi.judging.api.ClaimedTask
import vn.codenavi.judging.api.EnqueueTaskCommand
import vn.codenavi.judging.api.FinalizeOutcome
import vn.codenavi.judging.api.FinalizeTaskResultCommand
import vn.codenavi.judging.api.JudgingApi
import vn.codenavi.submission.api.AdmitSubmissionCommand
import vn.codenavi.submission.api.SubmissionApi
import java.time.Instant
import java.util.UUID
import java.util.concurrent.Callable
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

@SpringBootTest(classes = [CodeNaviServerApplication::class])
class JudgingLeaseRecoveryIntegrationTest : Postgres17IntegrationSupport() {
    @Autowired private lateinit var jdbc: JdbcClient
    @Autowired private lateinit var judging: JudgingApi
    @Autowired private lateinit var submissions: SubmissionApi

    private val now = Instant.parse("2027-01-04T03:00:00Z")
    private val domain = "lease-recovery-${UUID.randomUUID()}"
    private val capability = "algorithm:$domain"
    private val revision = UUID.randomUUID()

    @Test
    fun `normal claim replaces an expired lease once and rejects the stopped worker on both sides of recovery`() {
        val record = enqueue("recover")
        val workerA = checkNotNull(claim("worker-a", now))
        val expiry = now.plusSeconds(5)

        assertThat(claim("before-expiry", expiry.minusSeconds(1))).isNull()
        assertThat(claim("other-profile", expiry, key = "$capability-other")).isNull()
        assertThat(claim("other-executor", expiry, executor = "test-v2")).isNull()
        assertThat(claim("other-runtime", expiry, digest = "runtime-2")).isNull()
        assertThat(claim("priority-cap", expiry, maxPriority = 1)).isNull()
        assertThat(finalize(workerA, "WA", expiry)).isEqualTo(FinalizeOutcome.STALE_REJECTED)

        val gate = CountDownLatch(1)
        val pool = Executors.newFixedThreadPool(2)
        val recovered = try {
            val candidates = listOf("worker-b", "worker-c").map { worker ->
                pool.submit(Callable {
                    gate.await()
                    claim(worker, expiry)
                })
            }
            gate.countDown()
            candidates.mapNotNull { it.get(10, TimeUnit.SECONDS) }.single()
        } finally {
            pool.shutdownNow()
        }
        assertThat(recovered.taskId).isEqualTo(workerA.taskId)
        assertThat(recovered.recordId).isEqualTo(record)
        assertThat(recovered.generation).isEqualTo(workerA.generation)
        assertThat(recovered.attempt).isEqualTo(2)
        assertThat(recovered.leaseHash).isNotEqualTo(workerA.leaseHash)
        assertThat(attemptOutcomes(workerA.taskId)).containsExactly("lease_expired", "active")

        val afterReplacement = expiry.plusSeconds(1)
        assertThat(judging.renewLease(workerA.taskId, workerA.attempt, workerA.leaseHash, 5, afterReplacement)).isNull()
        assertThat(finalize(workerA, "WA", afterReplacement)).isEqualTo(FinalizeOutcome.STALE_REJECTED)
        assertThat(finalize(recovered, "AC", afterReplacement)).isEqualTo(FinalizeOutcome.ACCEPTED)
        assertThat(finalize(recovered, "WA", afterReplacement)).isEqualTo(FinalizeOutcome.STALE_REJECTED)
        assertThat(attemptOutcomes(workerA.taskId)).containsExactly("lease_expired", "completed")
        assertThat(submissions.findPublicSummary(domain, 1, record)?.verdict).isEqualTo("AC")
        assertThat(resultCount(record)).isEqualTo(1)
    }

    @Test
    fun `claim retires exhausted leases as a terminal system error without blocking the next job`() {
        val record = enqueue("exhausted")
        val initial = checkNotNull(claim("first", now))
        assertThat(checkNotNull(claim("second", now.plusSeconds(5))).attempt).isEqualTo(2)
        val last = checkNotNull(claim("third", now.plusSeconds(10)))
        assertThat(last.attempt).isEqualTo(3)

        val next = enqueue("waiting", now.plusSeconds(14))
        assertThat(claim("wrong-digest", now.plusSeconds(15), digest = "runtime-2")).isNull()
        // A20: the record mirrors real execution as soon as a worker claims the task.
        assertThat(submissions.findPublicSummary(domain, 1, record)?.lifecycle).isEqualTo("running")
        assertThat(claim("next", now.plusSeconds(15))?.recordId).isEqualTo(next)
        assertThat(claim("idle", now.plusSeconds(16))).isNull()

        val summary = checkNotNull(submissions.findPublicSummary(domain, 1, record))
        // A20: exhausted lease is an infrastructure terminal failure.
        assertThat(summary.lifecycle).isEqualTo("failed_infra")
        assertThat(summary.verdict).isEqualTo("SE")
        assertThat(summary.score).isNull()
        assertThat(summary.stars).isNull()
        assertThat(finalize(last, "AC", now.plusSeconds(16))).isEqualTo(FinalizeOutcome.STALE_REJECTED)
        assertThat(attemptOutcomes(initial.taskId)).containsExactly("lease_expired", "lease_expired", "lease_expired")
        assertThat(jdbc.sql("""
            SELECT COUNT(*)
            FROM judging.tasks
            WHERE id = :id AND status = 'dead_letter' AND last_infra_error = 'WORKER_LEASE_EXHAUSTED'
              AND lease_owner IS NULL AND lease_hash IS NULL AND lease_until IS NULL
        """.trimIndent())
            .param("id", initial.taskId).query(Int::class.java).single()).isEqualTo(1)
        assertThat(resultCount(record)).isEqualTo(1)
    }

    private fun enqueue(key: String, at: Instant = now): UUID {
        val record = submissions.admit(
            AdmitSubmissionCommand(domain, 1, 1, revisionId = revision, purpose = "submit", pillar = "algorithm",
                mode = "stdin_stdout", runtimeId = "javascript", idempotencyKey = key, sourceCode = "fixture"),
            at,
        )
        judging.enqueueTask(EnqueueTaskCommand(domain, record.recordId, record.generation, 5, capability, "test-v1", "runtime-1", emptyMap(), at))
        return record.recordId
    }

    private fun claim(
        worker: String,
        at: Instant,
        key: String = capability,
        executor: String = "test-v1",
        digest: String = "runtime-1",
        maxPriority: Int = 10,
    ) = judging.claimNextTask(worker, key, executor, digest, maxPriority, 5, at)

    private fun finalize(task: ClaimedTask, verdict: String, at: Instant) = judging.finalizeTaskResult(
        FinalizeTaskResultCommand(task.taskId, task.attempt, task.leaseHash, revision, verdict, null, null, emptyMap(), emptyMap(), at),
    )

    private fun attemptOutcomes(task: UUID): List<String> = jdbc.sql(
        "SELECT COALESCE(outcome, 'active') FROM judging.task_attempts WHERE task_id = :id ORDER BY attempt_no",
    ).param("id", task).query(String::class.java).list()

    private fun resultCount(record: UUID): Int = jdbc.sql("SELECT COUNT(*) FROM submission.record_histories WHERE record_id = :id")
        .param("id", record).query(Int::class.java).single()
}
