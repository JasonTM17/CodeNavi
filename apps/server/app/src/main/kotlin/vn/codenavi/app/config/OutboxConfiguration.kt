package vn.codenavi.app.config

import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Value
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.scheduling.annotation.EnableScheduling
import org.springframework.scheduling.annotation.Scheduled
import org.springframework.transaction.support.TransactionTemplate
import vn.codenavi.app.worker.OutboxDispatcher
import vn.codenavi.app.worker.OutboxEventConsumer
import java.time.Clock

/**
 * Registers [OutboxDispatcher] unconditionally for direct invocation/testing, while keeping
 * background polling strictly opt-in via `codenavi.outbox.enabled=true` so tests stay deterministic.
 */
@Configuration
class OutboxConfiguration {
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
