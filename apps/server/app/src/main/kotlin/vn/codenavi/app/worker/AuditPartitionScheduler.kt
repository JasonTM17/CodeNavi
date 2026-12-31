package vn.codenavi.app.worker

import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Value
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.scheduling.annotation.EnableScheduling
import org.springframework.scheduling.annotation.Scheduled
import org.springframework.stereotype.Component

/**
 * A30: keeps `audit.events` monthly partitions ahead of the clock.
 *
 * V0009 only created partitions through 2027-03 and every later event fell into the unprunable
 * DEFAULT partition. `platform.ensure_audit_partitions` (V0025) creates the missing months, and this
 * scheduler calls it once a day so the rolling window never depends on hand-made migrations.
 * Fail-open: a partition-maintenance failure must never take the API down.
 */
@Component
@EnableScheduling
class AuditPartitionScheduler(
    private val jdbc: JdbcClient,
    @Value("\${codenavi.audit.partitions.enabled:true}") private val enabled: Boolean = true,
    @Value("\${codenavi.audit.partitions.months-ahead:3}") private val monthsAhead: Int = 3,
) {
    private val log = LoggerFactory.getLogger(javaClass)

    @Scheduled(
        initialDelayString = "\${codenavi.audit.partitions.initial-delay-ms:300000}",
        fixedDelayString = "\${codenavi.audit.partitions.interval-ms:86400000}",
    )
    fun ensurePartitions() {
        if (!enabled) return
        try {
            val created = jdbc.sql("SELECT platform.ensure_audit_partitions(:monthsAhead)")
                .param("monthsAhead", monthsAhead.coerceIn(0, 60))
                .query(Int::class.java)
                .single()
            if (created > 0) {
                log.info("Created {} audit.events partition(s) covering the next {} month(s)", created, monthsAhead)
            }
        } catch (ex: Exception) {
            log.warn("Audit partition maintenance failed; events continue in the DEFAULT partition", ex)
        }
    }
}
