package vn.codenavi.contest.domain

import java.time.Instant

enum class ContestPhase { SCHEDULED, RUNNING, FROZEN, ENDED }

/**
 * Pure single-Clock contest window evaluator (zero I/O, zero Spring imports).
 */
object ContestWindowPolicy {
    fun evaluate(startAt: Instant, freezeAt: Instant?, endAt: Instant, serverNow: Instant): ContestPhase = when {
        serverNow.isBefore(startAt) -> ContestPhase.SCHEDULED
        !serverNow.isBefore(endAt) -> ContestPhase.ENDED
        freezeAt != null && !serverNow.isBefore(freezeAt) -> ContestPhase.FROZEN
        else -> ContestPhase.RUNNING
    }
}
