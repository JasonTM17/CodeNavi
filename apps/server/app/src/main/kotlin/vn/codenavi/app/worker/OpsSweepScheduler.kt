package vn.codenavi.app.worker

import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Value
import org.springframework.scheduling.annotation.EnableScheduling
import org.springframework.scheduling.annotation.Scheduled
import org.springframework.stereotype.Component
import vn.codenavi.game.api.GameApi
import vn.codenavi.identity.api.IdentityApi
import java.time.Clock
import java.time.Duration

/**
 * A21: `PostgresGameRepository.sweepAbandonedHolds` and
 * `PostgresIdentityRepository.sweepExpiredOidcStates` existed but nothing ever called them, so run
 * holds leaked and expired OIDC states accumulated forever. This scheduler is their single caller.
 *
 * Both sweeps are idempotent batch deletes, so a missed tick only delays cleanup. Fail-open: a
 * maintenance failure must never take the request path down.
 */
@Component
@EnableScheduling
class OpsSweepScheduler(
    private val gameApi: GameApi,
    private val identityApi: IdentityApi,
    private val clock: Clock,
    @Value("\${codenavi.ops.sweep.enabled:true}") private val enabled: Boolean = true,
    @Value("\${codenavi.ops.sweep.hold-age-minutes:30}") private val holdAgeMinutes: Long = 30,
    @Value("\${codenavi.ops.sweep.batch-size:500}") private val batchSize: Int = 500,
) {
    private val log = LoggerFactory.getLogger(javaClass)

    @Scheduled(
        initialDelayString = "\${codenavi.ops.sweep.initial-delay-ms:60000}",
        fixedDelayString = "\${codenavi.ops.sweep.interval-ms:300000}",
    )
    fun sweep() {
        if (!enabled) return
        val now = clock.instant()
        val cutoff = now.minus(Duration.ofMinutes(holdAgeMinutes.coerceIn(1, 24 * 60)))
        val limit = batchSize.coerceIn(1, 1000)
        try {
            val holds = gameApi.sweepAbandonedHolds(cutoff, limit)
            if (holds > 0) log.info("Released {} abandoned game run hold(s)", holds)
        } catch (ex: Exception) {
            log.warn("Abandoned run-hold sweep failed", ex)
        }
        try {
            val states = identityApi.sweepExpiredOidcStates(now, limit)
            if (states > 0) log.info("Deleted {} expired OIDC state(s)", states)
        } catch (ex: Exception) {
            log.warn("Expired OIDC state sweep failed", ex)
        }
    }
}
