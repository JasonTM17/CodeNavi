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

    /**
     * Validates the order of contest boundaries. A freeze exactly at endAt is rejected,
     * matching the API contract (freeze must be strictly inside the contest window).
     */
    fun validationError(startAt: Instant, freezeAt: Instant?, endAt: Instant): String? = when {
        !endAt.isAfter(startAt) -> "INVALID_CONTEST_WINDOW"
        freezeAt != null && (freezeAt.isBefore(startAt) || !freezeAt.isBefore(endAt)) -> "INVALID_CONTEST_FREEZE"
        else -> null
    }

    /**
     * API-facing lifecycle state. Archived wins over clock; otherwise upcoming/running/ended
     * (frozen remains "running" for state while [evaluate] exposes the finer FROZEN phase).
     */
    fun state(status: String, startAt: Instant, endAt: Instant, serverNow: Instant): String = when {
        status == "archived" -> "archived"
        serverNow.isBefore(startAt) -> "upcoming"
        serverNow.isBefore(endAt) -> "running"
        else -> "ended"
    }

    fun phaseName(startAt: Instant, freezeAt: Instant?, endAt: Instant, serverNow: Instant): String =
        evaluate(startAt, freezeAt, endAt, serverNow).name

    /**
     * Scoreboard cutoff: public projections freeze at freezeAt during [freezeAt, endAt);
     * staff views and non-frozen windows replay up to endAt.
     */
    fun projectionCutoff(
        freezeAt: Instant?,
        endAt: Instant,
        serverNow: Instant,
        includeFrozenOut: Boolean,
    ): Pair<Instant, Boolean> {
        return if (!includeFrozenOut && freezeAt != null && !serverNow.isBefore(freezeAt) && serverNow.isBefore(endAt)) {
            freezeAt to true
        } else {
            endAt to false
        }
    }
}
