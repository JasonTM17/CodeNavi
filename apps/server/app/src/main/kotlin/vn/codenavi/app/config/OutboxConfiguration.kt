package vn.codenavi.app.config

import com.fasterxml.jackson.databind.ObjectMapper
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Value
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty
import org.springframework.context.ApplicationEventPublisher
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.scheduling.annotation.EnableScheduling
import org.springframework.scheduling.annotation.Scheduled
import org.springframework.transaction.support.TransactionTemplate
import vn.codenavi.app.worker.OutboxDispatcher
import vn.codenavi.app.worker.OutboxEventConsumer
import vn.codenavi.app.worker.OutboxEventRecord
import java.time.Clock
import java.time.Instant
import java.util.UUID

/**
 * Decoupled application event published by [ApplicationOutboxEventConsumer] when a
 * `submission.accepted` outbox row is claimed inside `platform.processed_events`.
 */
data class SubmissionAcceptedOutboxEvent(
    val eventId: UUID,
    val domainId: String,
    val recordId: UUID,
    val problemId: Int,
    val purpose: String,
    val runtimeId: String,
    val generation: Int,
    val correlationId: String?,
    val occurredAt: Instant,
)

/**
 * Default durable outbox consumer translating `submission.outbox_events` rows into
 * internal Spring application events without coupling `OutboxConfiguration` to module services.
 */
class ApplicationOutboxEventConsumer(
    private val objectMapper: ObjectMapper,
    private val eventPublisher: ApplicationEventPublisher,
) : OutboxEventConsumer {
    private val log = LoggerFactory.getLogger(javaClass)

    override val consumerName: String = CONSUMER_NAME

    override fun handle(event: OutboxEventRecord) {
        when (event.eventType) {
            EVENT_SUBMISSION_ACCEPTED -> {
                val payload = objectMapper.readTree(event.payloadJson)
                val recordId = payload.path("recordId").takeIf { it.isTextual }?.asText()
                    ?.let { UUID.fromString(it) }
                    ?: event.aggregateId
                val problemId = payload.path("pid").takeIf { it.isIntegralNumber }?.asInt()
                    ?: payload.path("problemId").takeIf { it.isIntegralNumber }?.asInt()
                    ?: throw IllegalStateException("Missing pid in $EVENT_SUBMISSION_ACCEPTED payload")
                val purpose = payload.path("purpose").takeIf { it.isTextual }?.asText() ?: "submit"
                val runtimeId = payload.path("runtimeId").takeIf { it.isTextual }?.asText() ?: ""
                eventPublisher.publishEvent(
                    SubmissionAcceptedOutboxEvent(
                        eventId = event.eventId,
                        domainId = event.domainId,
                        recordId = recordId,
                        problemId = problemId,
                        purpose = purpose,
                        runtimeId = runtimeId,
                        generation = event.generation,
                        correlationId = event.correlationId,
                        occurredAt = event.createdAt,
                    ),
                )
                log.debug(
                    "Dispatched outbox event type={} eventId={} domain={} recordId={} problemId={} purpose={}",
                    event.eventType,
                    event.eventId,
                    event.domainId,
                    recordId,
                    problemId,
                    purpose,
                )
            }
            else -> {
                log.warn(
                    "Ignoring unsupported outbox eventType={} schemaVersion={} eventId={}",
                    event.eventType,
                    event.schemaVersion,
                    event.eventId,
                )
            }
        }
    }

    companion object {
        const val CONSUMER_NAME = "platform-event-router-v1"
        const val EVENT_SUBMISSION_ACCEPTED = "submission.accepted"
    }
}

/**
 * Registers [OutboxDispatcher] and the default [ApplicationOutboxEventConsumer] unconditionally
 * for direct invocation/testing, while keeping background polling strictly opt-in via
 * `codenavi.outbox.enabled=true` so tests stay deterministic.
 */
@Configuration
class OutboxConfiguration {
    @Bean
    fun applicationOutboxEventConsumer(
        objectMapper: ObjectMapper,
        eventPublisher: ApplicationEventPublisher,
    ): OutboxEventConsumer = ApplicationOutboxEventConsumer(
        objectMapper = objectMapper,
        eventPublisher = eventPublisher,
    )

    @Bean
    fun outboxDispatcher(
        jdbc: JdbcClient,
        tx: TransactionTemplate,
        clock: Clock,
        consumers: List<OutboxEventConsumer>,
        @Value("\${codenavi.outbox.batch-size:50}") batchSize: Int,
    ): OutboxDispatcher = OutboxDispatcher(
        jdbc = jdbc,
        tx = tx,
        clock = clock,
        consumers = consumers,
        batchSize = batchSize,
    )
}

@Configuration
@EnableScheduling
@ConditionalOnProperty(
    name = ["codenavi.outbox.enabled"],
    havingValue = "true",
    matchIfMissing = false,
)
class OutboxSchedulerConfiguration(
    private val outboxDispatcher: OutboxDispatcher,
) {
    private val log = LoggerFactory.getLogger(javaClass)

    @Scheduled(
        initialDelayString = "\${codenavi.outbox.initial-delay-ms:5000}",
        fixedDelayString = "\${codenavi.outbox.interval-ms:2000}",
    )
    fun pollOutbox() {
        try {
            val summary = outboxDispatcher.dispatchBatch()
            if (summary.dispatched > 0 || summary.failed > 0 || summary.duplicatesSkipped > 0) {
                log.info(
                    "Outbox dispatch sweep: claimed={} dispatched={} duplicates={} failed={}",
                    summary.claimed,
                    summary.dispatched,
                    summary.duplicatesSkipped,
                    summary.failed,
                )
            }
        } catch (ex: Exception) {
            log.warn("Outbox dispatch sweep failed: {}", ex.javaClass.simpleName)
        }
    }
}
