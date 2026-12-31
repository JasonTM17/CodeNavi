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

    private class MutableClock(private var current: Instant) : Clock() {
        override fun getZone(): ZoneOffset = ZoneOffset.UTC

        override fun withZone(zone: java.time.ZoneId?): Clock = this

        override fun instant(): Instant = current

        fun advanceSeconds(seconds: Long) {
            current = current.plusSeconds(seconds)
        }
    }

    @Test
    fun `OutboxDispatcher rolls back failed consumer atomically, dispatches once, and deduplicates replays`() {
        val now = Instant.parse("2027-01-04T03:00:00Z")
        val clock = MutableClock(now)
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
        // C10: failed attempts schedule exponential backoff via next_retry_at.
        clock.advanceSeconds(OutboxDispatcher.BASE_BACKOFF_SECONDS + 1)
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
    fun `OutboxDispatcher dead-letters 50 poison pills after attempts accrue and never blocks event 51`() {
        val now = Instant.parse("2027-01-04T04:00:00Z")
        val clock = MutableClock(now)
        // Isolate this sweep from rows other integration tests created.
        jdbc.sql("UPDATE submission.outbox_events SET published_at = :now WHERE published_at IS NULL")
            .param("now", java.sql.Timestamp.from(now))
            .update()

        val domain = "outbox-poison-${UuidV7.generate(now)}"
        val poisonIds = (1..50).map { index ->
            val eventId = UuidV7.generate(now.plusMillis(index.toLong()))
            val aggregateId = UuidV7.generate(now.plusMillis(index.toLong()))
            jdbc.sql(
                """
                INSERT INTO submission.outbox_events
                    (event_id, event_type, schema_version, domain_id, aggregate_id, generation, correlation_id, payload, created_at)
                VALUES
                    (:eventId, 'submission.accepted', 1, :domainId, :aggregateId, 1, NULL, '{}'::jsonb, :createdAt)
                """.trimIndent(),
            )
                .param("eventId", eventId)
                .param("domainId", domain)
                .param("aggregateId", aggregateId)
                .param("createdAt", java.sql.Timestamp.from(now.plusMillis(index.toLong())))
                .update()
            eventId
        }
        val goodEventId = UuidV7.generate(now.plusSeconds(10))
        jdbc.sql(
            """
            INSERT INTO submission.outbox_events
                (event_id, event_type, schema_version, domain_id, aggregate_id, generation, correlation_id, payload, created_at)
            VALUES
                (:eventId, 'submission.accepted', 1, :domainId, :aggregateId, 1, NULL, '{}'::jsonb, :createdAt)
            """.trimIndent(),
        )
            .param("eventId", goodEventId)
            .param("domainId", domain)
            .param("aggregateId", UuidV7.generate(now))
            .param("createdAt", java.sql.Timestamp.from(now.plusSeconds(10)))
            .update()

        val poisonSet = poisonIds.toSet()
        val handledGood = AtomicInteger(0)
        val consumer = object : OutboxEventConsumer {
            override val consumerName: String = "it-poison-consumer-${UuidV7.generate(now)}"
            override fun handle(event: OutboxEventRecord) {
                if (event.eventId in poisonSet) throw IllegalStateException("poison pill")
                if (event.eventId == goodEventId) handledGood.incrementAndGet()
            }
        }
        val dispatcher = OutboxDispatcher(jdbc, tx, clock, consumers = listOf(consumer), batchSize = 50)

        // Sweep 1: 50 poison pills are claimed, all fail, and attempts=1 is committed outside
        // the rolled-back dispatch transaction (never reset to 0).
        val first = dispatcher.dispatchBatch()
        assertThat(first.failed).isEqualTo(50)
        assertThat(first.dispatched).isZero()
        val afterFirst = jdbc.sql(
            """
            SELECT COUNT(*) FILTER (WHERE attempts = 1 AND next_retry_at IS NOT NULL AND dead_lettered_at IS NULL),
                   COUNT(*) FILTER (WHERE published_at IS NULL)
            FROM submission.outbox_events
            WHERE domain_id = :domainId AND event_id <> :goodId
            """.trimIndent(),
        )
            .param("domainId", domain)
            .param("goodId", goodEventId)
            .query { rs, _ -> rs.getLong(1) to rs.getLong(2) }
            .single()
        assertThat(afterFirst.first).isEqualTo(50L)
        assertThat(afterFirst.second).isEqualTo(50L)

        // Sweep 2 (same clock): poison pills are backed off, so event #51 is claimed and
        // dispatched immediately instead of being starved behind the 50 poison pills.
        val second = dispatcher.dispatchBatch()
        assertThat(second.dispatched).isEqualTo(1)
        assertThat(handledGood.get()).isEqualTo(1)
        val goodPublished = jdbc.sql("SELECT published_at IS NOT NULL FROM submission.outbox_events WHERE event_id = :id")
            .param("id", goodEventId)
            .query(Boolean::class.java)
            .single()
        assertThat(goodPublished).isTrue()

        // Four more failed attempts with advanced clocks reach MAX_ATTEMPTS and dead-letter all 50.
        repeat(OutboxDispatcher.MAX_ATTEMPTS - 1) {
            clock.advanceSeconds(OutboxDispatcher.MAX_BACKOFF_SECONDS + 1)
            dispatcher.dispatchBatch()
        }
        val deadLettered = jdbc.sql(
            """
            SELECT COUNT(*)
            FROM submission.outbox_events
            WHERE domain_id = :domainId
              AND event_id <> :goodId
              AND attempts = :maxAttempts
              AND dead_lettered_at IS NOT NULL
              AND next_retry_at IS NULL
              AND published_at IS NULL
            """.trimIndent(),
        )
            .param("domainId", domain)
            .param("goodId", goodEventId)
            .param("maxAttempts", OutboxDispatcher.MAX_ATTEMPTS)
            .query(Long::class.java)
            .single()
        assertThat(deadLettered).isEqualTo(50L)

        // Dead-lettered rows are never claimed again.
        val afterDeadLetter = dispatcher.dispatchBatch()
        assertThat(afterDeadLetter.claimed).isZero()
        assertThat(afterDeadLetter.failed).isZero()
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

    /**
     * A18 regression: a draft deleted at version N comes back only for a client that observed the
     * tombstone (`baseVersion == N`), while a stale offline edit (`baseVersion < N`) stays 409 and the
     * tombstone stays in place.
     */
    @Test
    fun `draft tombstone resurrects only for the tombstone version and rejects stale base versions`() {
        val now = Instant.parse("2027-01-04T03:00:00Z")
        val domain = "learn-resurrect-${UuidV7.generate(now)}"
        val revId = UuidV7.generate(now)

        val inserted = learningService.syncDraft(domain, 77L, 3, "cpp", revId, 0L, "v1", now)
        assertThat(inserted).isInstanceOf(DraftSyncResult.Saved::class.java)
        assertThat((inserted as DraftSyncResult.Saved).version).isEqualTo(1L)

        val edited = learningService.syncDraft(domain, 77L, 3, "cpp", revId, 1L, "v2", now)
        assertThat(edited).isInstanceOf(DraftSyncResult.Saved::class.java)
        assertThat((edited as DraftSyncResult.Saved).version).isEqualTo(2L)

        // Delete bumps the stored version to 3 and keeps the content empty.
        assertThat(learningService.deleteDraft(domain, 77L, 3, "cpp", revId, 2L, now)).isTrue()

        // A stale offline edit still authored against v2 must not bring the draft back.
        val stale = learningService.syncDraft(domain, 77L, 3, "cpp", revId, 2L, "stale-offline", now)
        assertThat(stale).isInstanceOf(DraftSyncResult.Conflict::class.java)
        val staleConflict = stale as DraftSyncResult.Conflict
        assertThat(staleConflict.serverVersion).isEqualTo(3L)
        assertThat(staleConflict.deleted).isTrue()

        // An edit authored against the tombstone (v3) resurrects it at v4 with nothing deleted.
        val revived = learningService.syncDraft(domain, 77L, 3, "cpp", revId, 3L, "revived", now)
        assertThat(revived).isInstanceOf(DraftSyncResult.Saved::class.java)
        val revivedSaved = revived as DraftSyncResult.Saved
        assertThat(revivedSaved.version).isEqualTo(4L)
        assertThat(revivedSaved.content).isEqualTo("revived")

        val snapshot = learningService.getDraft(domain, 77L, 3, "cpp", revId)
        assertThat(snapshot?.version).isEqualTo(4L)
        assertThat(snapshot?.deleted).isFalse()
        assertThat(snapshot?.content).isEqualTo("revived")
    }
}
