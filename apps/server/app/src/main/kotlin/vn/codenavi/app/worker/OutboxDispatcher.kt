package vn.codenavi.app.worker

import org.slf4j.LoggerFactory
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.transaction.support.TransactionTemplate
import java.sql.Timestamp
import java.time.Clock
import java.time.Instant
import java.util.UUID

data class OutboxEventRecord(
    val eventId: UUID,
    val eventType: String,
    val schemaVersion: Int,
    val domainId: String,
    val aggregateId: UUID,
    val generation: Int,
    val correlationId: String?,
    val payloadJson: String,
    val createdAt: Instant,
)

data class OutboxDispatchSummary(
    val claimed: Int,
    val dispatched: Int,
    val duplicatesSkipped: Int,
    val failed: Int,
)

/**
 * Consumer contract invoked by [OutboxDispatcher] inside the same PostgreSQL transaction
 * that records the `(consumer_name, event_id)` claim in `platform.processed_events`.
 */
interface OutboxEventConsumer {
    val consumerName: String
    fun handle(event: OutboxEventRecord)
}

/**
 * Bounded durable outbox dispatcher polling `submission.outbox_events` with
 * `FOR UPDATE SKIP LOCKED` and guarding consumer idempotency via `platform.processed_events`.
 *
 * Keeps `submission` and `DomainEventListeners.kt` untouched; post-merge wiring can move
 * standings rebuilds or external brokers onto [OutboxEventConsumer] beans without schema changes.
 */
class OutboxDispatcher(
    private val jdbc: JdbcClient,
    private val tx: TransactionTemplate,
    private val clock: Clock,
    private val consumers: List<OutboxEventConsumer> = emptyList(),
    private val defaultConsumerName: String = DEFAULT_CONSUMER_NAME,
    private val batchSize: Int = DEFAULT_BATCH_SIZE,
) {
    private val log = LoggerFactory.getLogger(javaClass)

    fun dispatchBatch(): OutboxDispatchSummary {
        val now = clock.instant()
        val safeBatch = batchSize.coerceIn(1, MAX_BATCH_SIZE)
        var claimedCount = 0
        var dispatchedCount = 0
        var duplicatesSkipped = 0
        var failedCount = 0

        val eventIds = tx.execute {
            jdbc.sql(
                """
                SELECT event_id
                FROM submission.outbox_events
                WHERE published_at IS NULL
                ORDER BY created_at ASC, event_id ASC
                LIMIT :batchSize
                FOR UPDATE SKIP LOCKED
                """.trimIndent(),
            )
                .param("batchSize", safeBatch)
                .query(UUID::class.java)
                .list()
        } ?: emptyList()

        for (eventId in eventIds) {
            try {
                val handled = dispatchOne(eventId, now)
                if (handled != DispatchOutcome.SKIPPED) {
                    claimedCount += 1
                }
                if (handled == DispatchOutcome.DISPATCHED) {
                    dispatchedCount += 1
                } else if (handled == DispatchOutcome.DUPLICATE) {
                    duplicatesSkipped += 1
                }
            } catch (ex: Exception) {
                claimedCount += 1
                failedCount += 1
                // Leave published_at NULL so a subsequent poll retries safely; processed_events rolls back atomically.
                log.warn("Outbox event dispatch failed eventId={} error={}", eventId, ex.javaClass.simpleName)
            }
        }

        return OutboxDispatchSummary(
            claimed = claimedCount,
            dispatched = dispatchedCount,
            duplicatesSkipped = duplicatesSkipped,
            failed = failedCount,
        )
    }

    private fun dispatchOne(eventId: UUID, now: Instant): DispatchOutcome {
        return tx.execute {
            val event = jdbc.sql(
                """
                SELECT event_id, event_type, schema_version, domain_id, aggregate_id,
                       generation, correlation_id, payload::text AS payload_json, created_at
                FROM submission.outbox_events
                WHERE event_id = :eventId AND published_at IS NULL
                FOR UPDATE SKIP LOCKED
                """.trimIndent(),
            )
                .param("eventId", eventId)
                .query { rs, _ ->
                    OutboxEventRecord(
                        eventId = rs.getObject("event_id", UUID::class.java),
                        eventType = rs.getString("event_type"),
                        schemaVersion = rs.getInt("schema_version"),
                        domainId = rs.getString("domain_id"),
                        aggregateId = rs.getObject("aggregate_id", UUID::class.java),
                        generation = rs.getInt("generation"),
                        correlationId = rs.getString("correlation_id"),
                        payloadJson = rs.getString("payload_json"),
                        createdAt = rs.getTimestamp("created_at").toInstant(),
                    )
                }
                .optional()
                .orElse(null) ?: return@execute DispatchOutcome.SKIPPED

            var anyNewEffect = false
            if (consumers.isEmpty()) {
                val claimed = claimProcessedEvent(defaultConsumerName, event.eventId, now)
                anyNewEffect = claimed
            } else {
                for (consumer in consumers) {
                    val claimed = claimProcessedEvent(consumer.consumerName, event.eventId, now)
                    if (claimed) {
                        consumer.handle(event)
                        anyNewEffect = true
                    }
                }
            }

            jdbc.sql(
                """
                UPDATE submission.outbox_events
                SET published_at = :now
                WHERE event_id = :eventId AND published_at IS NULL
                """.trimIndent(),
            )
                .param("now", Timestamp.from(now))
                .param("eventId", event.eventId)
                .update()

            if (anyNewEffect) DispatchOutcome.DISPATCHED else DispatchOutcome.DUPLICATE
        } ?: DispatchOutcome.SKIPPED
    }

    private fun claimProcessedEvent(consumerName: String, eventId: UUID, now: Instant): Boolean {
        val inserted = jdbc.sql(
            """
            INSERT INTO platform.processed_events (consumer_name, event_id, processed_at)
            VALUES (:consumerName, :eventId, :now)
            ON CONFLICT (consumer_name, event_id) DO NOTHING
            """.trimIndent(),
        )
            .param("consumerName", consumerName)
            .param("eventId", eventId)
            .param("now", Timestamp.from(now))
            .update()
        return inserted == 1
    }

    private enum class DispatchOutcome {
        DISPATCHED,
        DUPLICATE,
        SKIPPED,
    }

    companion object {
        const val DEFAULT_CONSUMER_NAME = "outbox-dispatcher-v1"
        const val DEFAULT_BATCH_SIZE = 50
        const val MAX_BATCH_SIZE = 200
    }
}
