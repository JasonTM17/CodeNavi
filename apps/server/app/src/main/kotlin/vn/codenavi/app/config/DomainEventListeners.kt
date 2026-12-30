package vn.codenavi.app.config

import org.slf4j.LoggerFactory
import org.springframework.stereotype.Component
import org.springframework.transaction.event.TransactionPhase
import org.springframework.transaction.event.TransactionalEventListener
import vn.codenavi.authoring.api.PublicationChangedEvent
import vn.codenavi.catalog.service.CatalogService
import vn.codenavi.contest.service.ContestScoreboardService
import vn.codenavi.submission.api.ContestSubmissionChangedEvent

/**
 * Post-commit domain event wiring keeping modules decoupled and cycle-free.
 * Both listeners run strictly AFTER_COMMIT so rolled-back writes never trigger
 * cache invalidation or standings rebuilds.
 */
@Component
class DomainEventListeners(
    private val catalogService: CatalogService,
    private val contestScoreboardService: ContestScoreboardService,
    private val cacheInvalidationBus: CatalogCacheInvalidationBus,
) {
    private val log = LoggerFactory.getLogger(javaClass)

    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
    fun onPublicationChanged(event: PublicationChangedEvent) {
        try {
            catalogService.invalidateDetailCache(event.domainId, event.problemId)
            cacheInvalidationBus.publish(event.domainId, event.problemId)
        } catch (ex: Exception) {
            // Fail-open post-commit hook: cache invalidation never fails a committed authoring mutation.
            log.warn(
                "Post-commit publication event handling failed domain={} problem={} revision={} status={}",
                event.domainId,
                event.problemId,
                event.revisionId,
                event.status,
                ex,
            )
        }
    }

    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
    fun onContestSubmissionChanged(event: ContestSubmissionChangedEvent) {
        try {
            contestScoreboardService.rebuildStandingsIfExists(event.domainId, event.contestId, event.occurredAt)
        } catch (ex: Exception) {
            // Fail-open post-commit hook: standings rebuild failure never fails a committed submission mutation.
            log.warn(
                "Post-commit contest submission event handling failed domain={} contestId={} occurredAt={}",
                event.domainId,
                event.contestId,
                event.occurredAt,
                ex,
            )
        }
    }
}
