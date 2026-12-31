package vn.codenavi.integration

import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.test.annotation.DirtiesContext
import org.springframework.test.context.TestPropertySource
import vn.codenavi.app.CodeNaviServerApplication
import vn.codenavi.judging.api.EnqueueTaskCommand
import vn.codenavi.judging.api.JudgingApi
import vn.codenavi.platform.domain.UuidV7
import vn.codenavi.submission.api.AdmitSubmissionCommand
import vn.codenavi.submission.api.SubmissionApi
import java.time.Instant

@SpringBootTest(classes = [CodeNaviServerApplication::class])
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_CLASS)
@TestPropertySource(
    properties = [
        "codenavi.judging.requeue-scheduler.enabled=true",
        "codenavi.judging.requeue-scheduler.initial-delay-ms=100",
        "codenavi.judging.requeue-scheduler.interval-ms=200",
    ],
)
class JudgingRequeueSchedulerIntegrationTest : Postgres17IntegrationSupport() {

    @Autowired private lateinit var submissionApi: SubmissionApi
    @Autowired private lateinit var judgingApi: JudgingApi
    @Autowired private lateinit var jdbc: JdbcClient

    @Test
    fun `scheduler automatically requeues retryable leases, dead-letters exhausted tasks, and keeps active leases`() {
        val now = Instant.now()
        val domain = "sched-requeue-${UuidV7.generate(now)}"
        val revId = UuidV7.generate(now)

        val retrySub = submissionApi.admit(
            AdmitSubmissionCommand(domain, 1L, 1, null, revId, "submit", null, "algorithm", "stdin_stdout", "cpp", "k-retry", "code"),
            now,
        )
        val retryTask = judgingApi.enqueueTask(
            EnqueueTaskCommand(domain, retrySub.recordId, 1, 5, "stdin_stdout:cpp:$domain:retry", "v1", "sha-1", emptyMap(), now),
        )
        judgingApi.claimNextTask("w-1", "stdin_stdout:cpp:$domain:retry", "v1", "sha-1", 50, 1, now)

        val deadSub = submissionApi.admit(
            AdmitSubmissionCommand(domain, 2L, 1, null, revId, "submit", null, "algorithm", "stdin_stdout", "cpp", "k-dead", "code"),
            now,
        )
        val deadTask = judgingApi.enqueueTask(
            EnqueueTaskCommand(domain, deadSub.recordId, 1, 5, "stdin_stdout:cpp:$domain:dead", "v1", "sha-1", emptyMap(), now),
        )
        jdbc.sql("UPDATE judging.tasks SET max_attempts = 1 WHERE id = :id").param("id", deadTask).update()
        judgingApi.claimNextTask("w-2", "stdin_stdout:cpp:$domain:dead", "v1", "sha-1", 50, 1, now)

        val activeSub = submissionApi.admit(
            AdmitSubmissionCommand(domain, 3L, 1, null, revId, "submit", null, "algorithm", "stdin_stdout", "cpp", "k-active", "code"),
            now,
        )
        val activeTask = judgingApi.enqueueTask(
            EnqueueTaskCommand(domain, activeSub.recordId, 1, 5, "stdin_stdout:cpp:$domain:active", "v1", "sha-1", emptyMap(), now),
        )
        judgingApi.claimNextTask("w-3", "stdin_stdout:cpp:$domain:active", "v1", "sha-1", 50, 60, now)

        val deadline = System.nanoTime() + 8_000_000_000L
        while (System.nanoTime() < deadline) {
            val retryStatus = judgingApi.findTaskStatus(retryTask)?.status
            val deadStatus = judgingApi.findTaskStatus(deadTask)?.status
            if (retryStatus == "pending" && deadStatus == "dead_letter") break
            Thread.sleep(100)
        }

        assertThat(judgingApi.findTaskStatus(retryTask)?.status).isEqualTo("pending")
        assertThat(judgingApi.findTaskStatus(retryTask)?.attempt).isEqualTo(1)
        val retryAttemptOutcome = jdbc.sql("SELECT outcome FROM judging.task_attempts WHERE task_id = :id AND attempt_no = 1")
            .param("id", retryTask).query(String::class.java).single()
        assertThat(retryAttemptOutcome).isEqualTo("lease_expired")

        assertThat(judgingApi.findTaskStatus(deadTask)?.status).isEqualTo("dead_letter")
        val deadInfra = jdbc.sql("SELECT last_infra_error FROM judging.tasks WHERE id = :id")
            .param("id", deadTask).query(String::class.java).single()
        assertThat(deadInfra).isEqualTo("WORKER_LEASE_EXHAUSTED")
        val deadSummary = submissionApi.findPublicSummary(domain, 2L, deadSub.recordId)!!
        // A20: exhausted lease dead-letters the task and fails the record as failed_infra.
        assertThat(deadSummary.lifecycle).isEqualTo("failed_infra")
        assertThat(deadSummary.verdict).isEqualTo("SE")
        assertThat(deadSummary.score).isNull()
        assertThat(deadSummary.stars).isNull()

        assertThat(judgingApi.findTaskStatus(activeTask)?.status).isEqualTo("leased")
    }
}
