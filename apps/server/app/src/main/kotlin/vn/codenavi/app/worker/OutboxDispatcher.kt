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
 * C10/RT-10: bounded durable outbox dispatcher using three SHORT transactions per sweep:
 *
 * 1. Claim: leases a bounded batch (`FOR UPDATE SKIP LOCKED`, `leased_until = now + 30s`).
 * 2. Dispatch: [dispatchOne] runs each claimed event in its own short transaction. A failing
 *    consumer rolls back only this transaction (processed_events and published_at stay untouched).
 * 3. Outcome: recorded in a separate short transaction OUTSIDE [dispatchOne]'s catch block, so a
 *    rollback can never reset `attempts`. Failures apply exponential backoff via `next_retry_at`
 *    and dead-letter once [MAX_ATTEMPTS] is reached, so 50 poison pills cannot block event #51.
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
        val claimedEvents = claimBatch(now, safeBatch)
        if (claimedEvents.isEmpty()) {
            return OutboxDispatchSummary(claimed = 0, dispatched = 0, duplicatesSkipped = 0, failed = 0)
        }

        var claimedCount = 0
        var dispatchedCount = 0
        var duplicatesSkipped = 0
        var failedCount = 0

        for (event in claimedEvents) {
            var outcome: DispatchOutcome? = null
            var failure: Exception? = null
            try {
                outcome = dispatchOne(event, now)
            } catch (ex: Exception) {
                failure = ex
                log.warn(
                    "Outbox event dispatch failed eventId={} error={}",
                    event.eventId,
                    ex.javaClass.simpleName,
                )
            }
            // Short transaction 3: OUTSIDE the catch block so a rolled-back dispatchOne can
            // never roll back attempts / backoff / dead-letter bookkeeping.
            val recorded = recordOutcome(event.eventId, now, outcome, failure)
            if (outcome == null && failure != null) {
                if (recorded) claimedCount += 1
                failedCount += 1
            } else if (outcome != null && outcome != DispatchOutcome.SKIPPED) {
                claimedCount += 1
                if (outcome == DispatchOutcome.DISPATCHED) dispatchedCount += 1
                if (outcome == DispatchOutcome.DUPLICATE) duplicatesSkipped += 1
            }
        }

        return OutboxDispatchSummary(
            claimed = claimedCount,
            dispatched = dispatchedCount,
            duplicatesSkipped = duplicatesSkipped,
            failed = failedCount,
        )
    }

    /**
     * Short transaction 1: lease a bounded due batch and return the full event rows.
     * Never-tried rows (`next_retry_at IS NULL`) sort before scheduled retries so a retry
     * backlog cannot starve fresh events.
     */
    private fun claimBatch(now: Instant, safeBatch: Int): List<OutboxEventRecord> {
        val leaseUntil = now.plusSeconds(LEASE_SECONDS)
        return tx.execute {
            jdbc.sql(
                """
                UPDATE submission.outbox_events AS e
                SET leased_until = :leaseUntil
                WHERE e.event_id IN (
                    SELECT c.event_id
                    FROM submission.outbox_events AS c
                    WHERE c.published_at IS NULL
                      AND c.dead_lettered_at IS NULL
                      AND (c.next_retry_at IS NULL OR c.next_retry_at <= :now)
                      AND (c.leased_until IS NULL OR c.leased_until <= :now)
                    ORDER BY (c.next_retry_at IS NOT NULL) ASC, c.created_at ASC, c.event_id ASC
                    LIMIT :batchSize
                    FOR UPDATE SKIP LOCKED
                )
                RETURNING e.event_id, e.event_type, e.schema_version, e.domain_id, e.aggregate_id,
                          e.generation, e.correlation_id, e.payload::text AS payload_json, e.created_at
                """.trimIndent(),
            )
                .param("leaseUntil", Timestamp.from(leaseUntil))
                .param("now", Timestamp.from(now))
                .param("batchSize", safeBatch)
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
                .list()
        } ?: emptyList()
    }

    /**
     * Short transaction 2: consumer claim/handle + published_at commit for a single event.
     * Any exception rolls this transaction back atomically (`platform.processed_events`
     * claim and the side effect disappear together).
     */
    private fun dispatchOne(event: OutboxEventRecord, now: Instant): DispatchOutcome {
        return tx.execute {
            val locked = jdbc.sql(
                """
                SELECT event_id
                FROM submission.outbox_events
                WHERE event_id = :eventId
                  AND published_at IS NULL
                  AND dead_lettered_at IS NULL
                FOR UPDATE SKIP LOCKED
                """.trimIndent(),
            )
                .param("eventId", event.eventId)
                .query(UUID::class.java)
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
                SET published_at = :now,
                    leased_until = NULL,
                    next_retry_at = NULL
                WHERE event_id = :eventId AND published_at IS NULL
                """.trimIndent(),
            )
                .param("now", Timestamp.from(now))
                .param("eventId", event.eventId)
                .update()

            if (anyNewEffect) DispatchOutcome.DISPATCHED else DispatchOutcome.DUPLICATE
        } ?: DispatchOutcome.SKIPPED
    }

    /**
     * Short transaction 3: persist success cleanup or failure bookkeeping (attempts,
     * exponential backoff, dead-letter threshold) independently of [dispatchOne]'s rollback.
     */
    private fun recordOutcome(
        eventId: UUID,
        now: Instant,
        outcome: DispatchOutcome?,
        failure: Exception?,
    ): Boolean {
        return try {
            tx.execute {
                when {
                    failure != null -> {
                        val attempts = jdbc.sql(
                            """
                            SELECT attempts
                            FROM submission.outbox_events
                            WHERE event_id = :eventId AND published_at IS NULL AND dead_lettered_at IS NULL
                            FOR UPDATE
                            """.trimIndent(),
                        )
                            .param("eventId", eventId)
                            .query(Int::class.java)
                            .optional()
                            .orElse(null) ?: return@execute false
                        val nextAttempts = attempts + 1
                        if (nextAttempts >= MAX_ATTEMPTS) {
                            jdbc.sql(
                                """
                                UPDATE submission.outbox_events
                                SET attempts = :attempts,
                                    leased_until = NULL,
                                    next_retry_at = NULL,
                                    dead_lettered_at = :now
                                WHERE event_id = :eventId AND published_at IS NULL
                                """.trimIndent(),
                            )
                                .param("attempts", nextAttempts)
                                .param("now", Timestamp.from(now))
                                .param("eventId", eventId)
                                .update()
                        } else {
                            val nextRetryAt = now.plusSeconds(backoffSeconds(nextAttempts))
                            jdbc.sql(
                                """
                                UPDATE submission.outbox_events
                                SET attempts = :attempts,
                                    leased_until = NULL,
                                    next_retry_at = :nextRetryAt
                                WHERE event_id = :eventId AND published_at IS NULL
                                """.trimIndent(),
                            )
                                .param("attempts", nextAttempts)
                                .param("nextRetryAt", Timestamp.from(nextRetryAt))
                                .param("eventId", eventId)
                                .update()
                        }
                        true
                    }
                    outcome == DispatchOutcome.SKIPPED -> {
                        jdbc.sql(
                            """
                            UPDATE submission.outbox_events
                            SET leased_until = NULL
                            WHERE event_id = :eventId AND published_at IS NULL AND dead_lettered_at IS NULL
                            """.trimIndent(),
                        )
                            .param("eventId", eventId)
                            .update()
                        false
                    }
                    else -> {
                        jdbc.sql(
                            """
                            UPDATE submission.outbox_events
                            SET leased_until = NULL
                            WHERE event_id = :eventId AND published_at IS NOT NULL
                            """.trimIndent(),
                        )
                            .param("eventId", eventId)
                            .update()
                        true
                    }
                }
            } ?: false
        } catch (ex: Exception) {
            log.warn(
                "Outbox outcome bookkeeping failed eventId={} error={}",
                eventId,
                ex.javaClass.simpleName,
            )
            false
        }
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
        const val LEASE_SECONDS = 30L
        const val MAX_ATTEMPTS = 5
        const val BASE_BACKOFF_SECONDS = 2L
        const val MAX_BACKOFF_SECONDS = 300L

        /** Exponential backoff: 2s, 4s, 8s, 16s, capped at 300s. */
        fun backoffSeconds(attempts: Int): Long {
            val exponent = (attempts - 1).coerceAtLeast(0).coerceAtMost(16)
            val scaled = BASE_BACKOFF_SECONDS shl exponent
            return scaled.coerceAtMost(MAX_BACKOFF_SECONDS)
        }
    }
}
