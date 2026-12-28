package vn.codenavi.app.worker

import org.slf4j.LoggerFactory
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty
import org.springframework.context.annotation.Configuration
import org.springframework.scheduling.annotation.EnableScheduling
import org.springframework.scheduling.annotation.Scheduled
import vn.codenavi.judging.api.JudgingApi
import vn.codenavi.judging.api.RequeueSummary
import java.time.Clock

/**
 * Opt-in background sweep that reclaims expired worker leases so crashed workers do not leave
 * learner submissions stuck in `queued`. Disabled by default so unit and integration tests stay
 * deterministic unless explicitly enabled via `codenavi.judging.requeue-scheduler.enabled=true`.
 */
@Configuration
@EnableScheduling
@ConditionalOnProperty(
    name = ["codenavi.judging.requeue-scheduler.enabled"],
    havingValue = "true",
    matchIfMissing = false,
)
class JudgingRequeueScheduler(
    private val judgingApi: JudgingApi,
    private val clock: Clock,
) {
    private val log = LoggerFactory.getLogger(JudgingRequeueScheduler::class.java)

    @Scheduled(
        initialDelayString = "\${codenavi.judging.requeue-scheduler.initial-delay-ms:5000}",
        fixedDelayString = "\${codenavi.judging.requeue-scheduler.interval-ms:5000}",
    )
    fun sweepExpiredLeases() {
        try {
            val summary = runOnce()
            if (summary.requeued > 0 || summary.deadLettered > 0) {
                log.info(
                    "Reclaimed expired judging leases: requeued={}, deadLettered={}",
                    summary.requeued,
                    summary.deadLettered,
                )
            }
        } catch (ex: Exception) {
            // Keep scheduler alive on transient DB outages; next tick will retry safely via SKIP LOCKED.
            log.warn("Expired judging lease sweep failed: {}", ex.javaClass.simpleName)
        }
    }

    fun runOnce(): RequeueSummary = judgingApi.requeueExpiredTasks(clock.instant())
}
