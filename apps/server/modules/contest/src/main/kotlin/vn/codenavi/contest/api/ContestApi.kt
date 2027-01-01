package vn.codenavi.contest.api

import java.time.Instant
import java.util.UUID
import vn.codenavi.contest.domain.ContestWindowPolicy

data class ContestRecord(
    val id: UUID,
    val domainId: String,
    val slug: String,
    val title: String,
    val status: String,
    val startAt: Instant,
    val freezeAt: Instant?,
    val endAt: Instant,
    val description: String,
    val problemIds: List<Int>,
    val penaltyMinutes: Int,
    val createdByUid: Long?,
    val createdAt: Instant,
    val updatedAt: Instant,
    val scoring: String = "acm",
)

data class ContestRegistration(
    val uid: Long,
    val joinedAt: Instant,
)

data class CreateContestCommand(
    val domainId: String,
    val title: String,
    val description: String,
    val problemIds: List<Int>,
    val startAt: Instant,
    val freezeAt: Instant?,
    val endAt: Instant,
    val penaltyMinutes: Int,
    val createdByUid: Long,
    val now: Instant,
    val scoring: String = "acm",
)

data class ContestClarification(
    val id: UUID,
    val domainId: String,
    val contestId: UUID,
    val uid: Long,
    val visibility: String,
    val question: String,
    val answer: String?,
    val createdAt: Instant,
    val answeredAt: Instant?,
    /** A13: the staff member who answered, persisted in `contest.clarifications.answered_by_uid`. */
    val answeredByUid: Long? = null,
)

/**
 * A13: server-side admission contract for `POST /codenavi/api/v1/contests/{cid}/submissions`.
 * The contest module owns the window/registration/membership rules; the submission module keeps
 * owning judge admission, so the HTTP layer only maps this decision to a status code.
 */
sealed interface ContestEntryDecision {
    data object Allowed : ContestEntryDecision
    data object NotFound : ContestEntryDecision
    data object NotRunning : ContestEntryDecision
    data object NotRegistered : ContestEntryDecision
    data object ProblemNotInContest : ContestEntryDecision
}

interface ContestApi {
    fun createContest(domainId: String, slug: String, title: String, startAt: Instant, freezeAt: Instant?, endAt: Instant, now: Instant): UUID
    fun register(domainId: String, contestId: UUID, uid: Long, now: Instant): Boolean

    /**
     * Rule-carrying contest creation. Only the persistence-backed implementation owns this write
     * path: the default is an explicit "not supported for this variant" contract, so in-module test
     * doubles keep compiling and a mis-wired variant fails loudly on first use instead of silently
     * creating a contest with its rules dropped.
     */
    fun createContestWithRules(command: CreateContestCommand): UUID =
        throw UnsupportedOperationException(
            "ContestApi.createContestWithRules is not supported by this ContestApi variant; " +
                "wire the persistence-backed Postgres implementation",
        )

    fun listContests(domainId: String): List<ContestRecord> = emptyList()

    fun listContestsPage(domainId: String, offset: Int, limit: Int): List<ContestRecord> =
        listContests(domainId).drop(offset).take(limit)

    fun countContests(domainId: String): Int = listContests(domainId).size

    /**
     * A23: bounded read used by the tutor policy context. The previous shape loaded every contest a
     * domain ever created (unbounded) and filtered in memory on every tutor request. Implementations
     * should answer with one time-windowed lookup; the default keeps the old semantics for fakes.
     */
    fun hasActiveContestCoveringProblem(domainId: String, problemId: Int, now: Instant): Boolean =
        listContests(domainId).any { contest ->
            contest.status != "archived" &&
                !now.isBefore(contest.startAt) &&
                now.isBefore(contest.endAt) &&
                (problemId <= 0 || problemId in contest.problemIds)
        }

    /**
     * C08: true when the learner is registered in any contest that is running at [now]. This is
     * independent of the problem being asked about, so a contestant cannot escape the tutor
     * contest lock by supplying an unrelated practice problem id.
     */
    fun hasActiveContestRegistration(domainId: String, uid: Long, now: Instant): Boolean {
        val registered = listRegisteredContestIds(domainId, uid)
        if (registered.isEmpty()) return false
        return listContests(domainId).any { contest ->
            contest.id in registered &&
                contest.status != "archived" &&
                !now.isBefore(contest.startAt) &&
                now.isBefore(contest.endAt)
        }
    }

    fun findContest(domainId: String, contestId: UUID): ContestRecord? = null

    fun findRegistration(domainId: String, contestId: UUID, uid: Long): Instant? = null

    fun countRegistrations(domainId: String, contestId: UUID): Int = 0

    fun countRegistrationsByContestIds(domainId: String, contestIds: List<UUID>): Map<UUID, Int> =
        contestIds.associateWith { countRegistrations(domainId, it) }

    fun listRegisteredContestIds(domainId: String, uid: Long): Set<UUID> = emptySet()

    fun listRegistrations(domainId: String, contestId: UUID): List<ContestRegistration> = emptyList()

    fun archiveContest(domainId: String, contestId: UUID, now: Instant): Boolean = false

    fun listClarifications(domainId: String, contestId: UUID): List<ContestClarification> = emptyList()

    fun findClarification(domainId: String, contestId: UUID, clarificationId: UUID): ContestClarification? = null

    /**
     * A19 clarification write path. The persistence-backed implementation owns it; the default fails
     * loudly so a mis-wired variant surfaces on the first request instead of silently no-op'ing.
     */
    fun createClarification(
        domainId: String,
        contestId: UUID,
        uid: Long,
        visibility: String,
        question: String,
        now: Instant,
    ): ContestClarification = throw UnsupportedOperationException(
        "ContestApi.createClarification is not supported by this ContestApi variant; " +
            "wire the persistence-backed Postgres implementation",
    )

    fun answerClarification(
        domainId: String,
        contestId: UUID,
        clarificationId: UUID,
        answer: String,
        now: Instant,
    ): ContestClarification? = null

    /**
     * A13: same signature plus staff attribution. The default keeps the previous call shape for
     * implementations and test fakes; the Postgres repository persists the uid.
     */
    fun answerClarification(
        domainId: String,
        contestId: UUID,
        clarificationId: UUID,
        answer: String,
        now: Instant,
        answeredByUid: Long?,
    ): ContestClarification? = answerClarification(domainId, contestId, clarificationId, answer, now)

    /** A13: contest entry decision derived from the contest window, registration and problem list. */
    fun checkEntry(domainId: String, contestId: UUID, uid: Long, problemId: Int, now: Instant): ContestEntryDecision {
        val contest = findContest(domainId, contestId) ?: return ContestEntryDecision.NotFound
        if (contest.status == "archived" || contest.status == "draft") return ContestEntryDecision.NotFound
        if (ContestWindowPolicy.state(contest.status, contest.startAt, contest.endAt, now) != "running") {
            return ContestEntryDecision.NotRunning
        }
        if (problemId !in contest.problemIds) return ContestEntryDecision.ProblemNotInContest
        if (findRegistration(domainId, contestId, uid) == null) return ContestEntryDecision.NotRegistered
        return ContestEntryDecision.Allowed
    }
}
