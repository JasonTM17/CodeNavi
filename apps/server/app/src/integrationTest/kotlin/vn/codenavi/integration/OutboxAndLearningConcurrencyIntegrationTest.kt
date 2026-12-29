package vn.codenavi.integration

import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.transaction.support.TransactionTemplate
import vn.codenavi.app.CodeNaviServerApplication
import vn.codenavi.app.worker.OutboxDispatcher
import vn.codenavi.app.worker.OutboxEventConsumer
import vn.codenavi.app.worker.OutboxEventRecord
import vn.codenavi.learning.api.DraftSyncResult
import vn.codenavi.learning.service.LearningService
import vn.codenavi.platform.domain.UuidV7
import vn.codenavi.submission.api.AdmitSubmissionCommand
import vn.codenavi.submission.api.SubmissionApi
import vn.codenavi.support.service.SupportService
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

@SpringBootTest(classes = [CodeNaviServerApplication::class])
class OutboxAndLearningConcurrencyIntegrationTest : Postgres17IntegrationSupport() {

    @Autowired private lateinit var jdbc: JdbcClient
    @Autowired private lateinit var tx: TransactionTemplate
    @Autowired private lateinit var submissionApi: SubmissionApi
    @Autowired private lateinit var learningService: LearningService
    @Autowired private lateinit var supportService: SupportService

    @Test
    fun `OutboxDispatcher rolls back failed consumer atomically, dispatches once, and deduplicates replays`() {
        val now = Instant.parse("2027-01-04T03:00:00Z")
        val clock = Clock.fixed(now, ZoneOffset.UTC)
        val domain = "outbox-disp-${UuidV7.generate(now)}"
        val revId = UuidV7.generate(now)

        val admitted = submissionApi.admit(
            AdmitSubmissionCommand(domain, 7L, 1, null, revId, "submit", null, "algorithm", "stdin_stdout", "cpp", "od-1", "code"),
            now,
        )
        val eventId = jdbc.sql("SELECT event_id FROM submission.outbox_events WHERE aggregate_id = :id")
            .param("id", admitted.recordId)
            .query(UUID::class.java)
            .single()

        // Ensure other tests' unpublished rows do not interfere with this isolated event check.
        jdbc.sql("UPDATE submission.outbox_events SET published_at = :now WHERE event_id <> :eventId AND published_at IS NULL")
            .param("now", java.sql.Timestamp.from(now))
            .param("eventId", eventId)
            .update()

        val shouldFail = AtomicBoolean(true)
        val effectCount = AtomicInteger(0)
        val consumer = object : OutboxEventConsumer {
            override val consumerName: String = "it-outbox-consumer-${UuidV7.generate(now)}"
            override fun handle(event: OutboxEventRecord) {
                if (event.eventId != eventId) return
                if (shouldFail.get()) throw IllegalStateException("boom")
                effectCount.incrementAndGet()
            }
        }
        val dispatcher = OutboxDispatcher(jdbc, tx, clock, consumers = listOf(consumer), batchSize = 10)

        val failedSummary = dispatcher.dispatchBatch()
        assertThat(failedSummary.failed).isEqualTo(1)
        assertThat(failedSummary.dispatched).isZero()
        assertThat(effectCount.get()).isZero()
        val publishedIsNullAfterFail = jdbc.sql("SELECT (published_at IS NULL) FROM submission.outbox_events WHERE event_id = :id")
            .param("id", eventId)
            .query(Boolean::class.java)
            .single()
        assertThat(publishedIsNullAfterFail).isTrue()
        val processedAfterFail = jdbc.sql(
            "SELECT COUNT(*) FROM platform.processed_events WHERE consumer_name = :c AND event_id = :id",
        )
            .param("c", consumer.consumerName)
            .param("id", eventId)
            .query(Long::class.java)
            .single()
        assertThat(processedAfterFail).isZero()

        shouldFail.set(false)
        val okSummary = dispatcher.dispatchBatch()
        assertThat(okSummary.dispatched).isEqualTo(1)
        assertThat(effectCount.get()).isEqualTo(1)

        // Simulate reprocessing after resetting published_at -> processed_events blocks duplicate effect.
        jdbc.sql("UPDATE submission.outbox_events SET published_at = NULL WHERE event_id = :id")
            .param("id", eventId)
            .update()
        val replaySummary = dispatcher.dispatchBatch()
        assertThat(replaySummary.duplicatesSkipped).isEqualTo(1)
        assertThat(replaySummary.dispatched).isZero()
        assertThat(effectCount.get()).isEqualTo(1)
    }

    @Test
    fun `concurrent first inserts on learning drafts and preferences resolve cleanly without DuplicateKeyException`() {
        val now = Instant.parse("2027-01-04T03:00:00Z")
        val domain = "learn-race-${UuidV7.generate(now)}"
        val revId = UuidV7.generate(now)
        val pool = Executors.newFixedThreadPool(2)
        try {
            val draftStart = CountDownLatch(1)
            val draftFutures = (1..2).map { i ->
                pool.submit<DraftSyncResult> {
                    draftStart.await()
                    learningService.syncDraft(domain, 55L, 1, "cpp", revId, 0L, "code-$i", now)
                }
            }
            draftStart.countDown()
            val draftResults = draftFutures.map { it.get() }
            assertThat(draftResults.count { it is DraftSyncResult.Saved }).isEqualTo(1)
            assertThat(draftResults.count { it is DraftSyncResult.Conflict }).isEqualTo(1)

            val prefStart = CountDownLatch(1)
            val prefFutures = (1..2).map { i ->
                pool.submit<Long?> {
                    prefStart.await()
                    learningService.savePreferences(domain, 55L, """{"slot":$i}""", 0L, now)
                }
            }
            prefStart.countDown()
            val prefResults = prefFutures.map { it.get() }
            assertThat(prefResults.count { it == 1L }).isEqualTo(1)
            assertThat(prefResults.count { it == null }).isEqualTo(1)
        } finally {
            pool.shutdownNow()
        }

        // Support ticket preserves supplementary emoji at code point boundary 500.
        val summary = "a".repeat(499) + "\uD83D\uDE80" + "overflow"
        val ticket = supportService.createTicket(domain, 55L, "emoji-1", "judge_error", 1, null, summary, now)
        assertThat(ticket.summary).isEqualTo("a".repeat(499) + "\uD83D\uDE80")
        assertThat(ticket.summary.codePointCount(0, ticket.summary.length)).isEqualTo(500)
    }
}
