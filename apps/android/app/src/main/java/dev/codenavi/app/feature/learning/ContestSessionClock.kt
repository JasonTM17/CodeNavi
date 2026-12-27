package dev.codenavi.app.feature.learning

/**
 * Injected clock for all learning domain models. Wall clock and monotonic elapsed time are
 * strictly separated; domain logic never reads đồng hồ hệ thống wall-clock trực tiếp directly.
 */
interface LearningClock {
    fun wallClockMs(): Long
    fun elapsedMonotonicMs(): Long
}

enum class ContestMode { PRACTICE, CONTEST }

enum class ContestMilestone(val wire: String) {
    OPEN("open"),
    FREEZE("freeze"),
    CLOSED("closed"),
}

data class CountdownDisplay(
    val remainingMs: Long,
    val expired: Boolean,
    val textVi: String,
)

data class ResumeStatus(
    val phase: String,
    val remainingMs: Long,
    val canSubmitByClientTime: Boolean,
    val requiresServerResync: Boolean,
)

data class SubmissionTimingDecision(
    val acceptedLateSubmission: Boolean,
    val isLateByServerClock: Boolean,
    val reason: String,
)

data class MilestoneComparisonRow(
    val contestId: String,
    val milestone: String,
    val androidPhaseWire: String,
    val webLifecycleState: String,
    val webLabelVi: String,
    val publicScoreboardFrozen: Boolean,
    val publicScoreboardCutoffAtMs: Long,
    val publicScoreboardProjectionScope: String,
    val countdownRemainingMs: Long,
    val countdownExpired: Boolean,
    val countdownTextVi: String,
)

/**
 * Pure Kotlin contest clock anchored at (serverNowAtSyncMs, monotonicAtSyncMs) per U8 / TC-81.
 *
 * Rules mirrored from repository sources on HEAD:
 * - apps/web/src/domain/server-time.mjs: countdown(serverNowMs, deadlineMs) never reads device clock,
 *   expired when remaining <= 0, textVi = "Đã kết thúc" or "Còn ...".
 * - apps/api/src/domain/contest.cjs: contestState running iff startAt <= now < endAt; projectionCutoff
 *   freezes public scoreboard at freezeAt when freezeAt <= now < endAt, and returns to full after endAt
 *   (see also docs/contest-projection.md and docs/adr/0008-replay-safe-contest-projection.md).
 * - apps/web/src/features/contests/contest-view.mjs: STATE_LABELS running = "Đang diễn ra", ended =
 *   "Đã kết thúc"; freezeNotice only shown when board.frozen.
 */
class ContestSessionClock(
    val contestId: String,
    val mode: ContestMode,
    val startAtServerMs: Long,
    val freezeAtServerMs: Long?,
    val closesAtServerMs: Long,
    private val clock: LearningClock,
    serverNowAtSyncMs: Long,
    monotonicAtSyncMs: Long = clock.elapsedMonotonicMs(),
) {
    private var serverNowAtSyncMs: Long = serverNowAtSyncMs
        private set
    private var monotonicAtSyncMs: Long = monotonicAtSyncMs
        private set

    private var requiresResyncAfterResume: Boolean = false

    init {
        require(closesAtServerMs > startAtServerMs) { "closesAtServerMs must be after startAtServerMs" }
        freezeAtServerMs?.let {
            require(it >= startAtServerMs && it < closesAtServerMs) { "freezeAtServerMs must lie in [startAt, endAt)" }
        }
    }

    /** Monotonic server estimate; immune to wallClockMs changes. */
    fun serverNowEstimate(monotonicNowMs: Long = clock.elapsedMonotonicMs()): Long =
        serverNowAtSyncMs + (monotonicNowMs - monotonicAtSyncMs)

    fun remainingMs(monotonicNowMs: Long = clock.elapsedMonotonicMs()): Long =
        maxOf(0L, closesAtServerMs - serverNowEstimate(monotonicNowMs))

    fun canSubmitByClientTime(monotonicNowMs: Long = clock.elapsedMonotonicMs()): Boolean =
        !requiresResyncAfterResume && serverNowEstimate(monotonicNowMs) < closesAtServerMs

    fun currentMilestone(monotonicNowMs: Long = clock.elapsedMonotonicMs()): ContestMilestone =
        milestoneAt(serverNowEstimate(monotonicNowMs))

    fun milestoneAt(serverNowMs: Long): ContestMilestone = when {
        serverNowMs >= closesAtServerMs -> ContestMilestone.CLOSED
        freezeAtServerMs != null && serverNowMs >= freezeAtServerMs -> ContestMilestone.FREEZE
        else -> ContestMilestone.OPEN
    }

    /** Phase label on this Android model: "open", "freeze" or "closed". */
    fun phaseWire(monotonicNowMs: Long = clock.elapsedMonotonicMs()): String = when {
        serverNowEstimate(monotonicNowMs) >= closesAtServerMs -> ContestMilestone.CLOSED.wire
        else -> currentMilestone(monotonicNowMs).wire
    }

    fun countdown(monotonicNowMs: Long = clock.elapsedMonotonicMs()): CountdownDisplay {
        val remaining = remainingMs(monotonicNowMs)
        val expired = remaining <= 0L
        return CountdownDisplay(
            remainingMs = remaining,
            expired = expired,
            textVi = if (expired) "Đã kết thúc" else "Còn ${durationTextVi(remaining)}",
        )
    }

    fun hintAllowed(subjectRuleAllowsHint: Boolean = true): Boolean =
        mode == ContestMode.PRACTICE && subjectRuleAllowsHint

    /** App went to background and returns at ON_RESUME: never extends deadline, demands serverNow resync. */
    fun onResume(monotonicNowMs: Long = clock.elapsedMonotonicMs()): ResumeStatus {
        requiresResyncAfterResume = true
        val phase = phaseWire(monotonicNowMs)
        return ResumeStatus(
            phase = phase,
            remainingMs = remainingMs(monotonicNowMs),
            canSubmitByClientTime = canSubmitByClientTime(monotonicNowMs),
            requiresServerResync = requiresResyncAfterResume,
        )
    }

    /** Network change invalidates local clock confidence: demand serverNow resync, never extend. */
    fun onNetworkChanged(monotonicNowMs: Long = clock.elapsedMonotonicMs()): ResumeStatus = onResume(monotonicNowMs)

    /** Must be fed serverNow from an authoritative server response (never device wall clock). */
    fun resync(serverNowFromServerMs: Long, monotonicNowMs: Long = clock.elapsedMonotonicMs()) {
        serverNowAtSyncMs = serverNowFromServerMs
        monotonicAtSyncMs = monotonicNowMs
        requiresResyncAfterResume = false
    }

    fun publicScoreboardFrozenAt(serverNowMs: Long): Boolean =
        freezeAtServerMs != null && serverNowMs >= freezeAtServerMs && serverNowMs < closesAtServerMs

    fun publicScoreboardCutoffAt(serverNowMs: Long): Long =
        if (publicScoreboardFrozenAt(serverNowMs)) freezeAtServerMs ?: closesAtServerMs else closesAtServerMs

    fun evaluateSubmissionTiming(
        submittedAtServerMs: Long,
        responseArrivedAtServerMs: Long,
    ): SubmissionTimingDecision {
        val lateSubmit = submittedAtServerMs >= closesAtServerMs
        val lateResponse = responseArrivedAtServerMs > closesAtServerMs
        val isLate = lateSubmit || lateResponse
        return SubmissionTimingDecision(
            acceptedLateSubmission = false,
            isLateByServerClock = isLate,
            reason = if (isLate) "LATE_BY_SERVER_CLOCK" else "WITHIN_CONTEST_WINDOW",
        )
    }

    /**
     * Three milestones open / freeze / closed on one contestId compared against web rules extracted
     * from contest-view.mjs, server-time.mjs and contest.cjs / docs/contest-projection.md.
     */
    fun buildMilestoneComparisonTable(): List<MilestoneComparisonRow> {
        val freeze = freezeAtServerMs ?: ((startAtServerMs + closesAtServerMs) / 2L)
        val instants = listOf(
            Triple("open", startAtServerMs + ((freeze - startAtServerMs) / 2L).coerceAtLeast(0L), "open"),
            Triple("freeze", freeze, "freeze"),
            Triple("closed", closesAtServerMs + 1L, "closed"),
        )
        return instants.map { (label, serverNow, _) ->
            val rowMilestone = milestoneAt(serverNow).wire
            val androidPhase = if (serverNow >= closesAtServerMs) "closed" else rowMilestone
            val webState = if (serverNow >= closesAtServerMs) "ended" else "running"
            val webLabel = if (webState == "ended") "Đã kết thúc" else "Đang diễn ra"
            val frozen = publicScoreboardFrozenAt(serverNow)
            val remaining = maxOf(0L, closesAtServerMs - serverNow)
            val expired = remaining <= 0L
            MilestoneComparisonRow(
                contestId = contestId,
                milestone = label,
                androidPhaseWire = androidPhase,
                webLifecycleState = webState,
                webLabelVi = webLabel,
                publicScoreboardFrozen = frozen,
                publicScoreboardCutoffAtMs = publicScoreboardCutoffAt(serverNow),
                publicScoreboardProjectionScope = when {
                    frozen -> "frozen_at_freezeAt_createdAt_before_freezeAt"
                    label == "closed" -> "full_after_endAt"
                    else -> "live_before_freezeAt"
                },
                countdownRemainingMs = remaining,
                countdownExpired = expired,
                countdownTextVi = if (expired) "Đã kết thúc" else "Còn ${durationTextVi(remaining)}",
            )
        }
    }

    companion object {
        fun durationTextVi(remainingMs: Long): String {
            val clamped = maxOf(0L, remainingMs)
            val totalSeconds = (clamped + 999L) / 1000L
            if (totalSeconds < 60L) return "${totalSeconds}s"
            if (totalSeconds < 3600L) return "${(totalSeconds + 59L) / 60L}m"
            val totalMinutes = (totalSeconds + 59L) / 60L
            val days = totalMinutes / 1440L
            val hours = (totalMinutes % 1440L) / 60L
            val minutes = totalMinutes % 60L
            return when {
                days > 0L -> "${days}d ${hours}h"
                minutes == 0L -> "${hours}h"
                else -> "${hours}h ${minutes}m"
            }
        }
    }
}
