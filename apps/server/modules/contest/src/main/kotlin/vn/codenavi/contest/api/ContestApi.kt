package vn.codenavi.contest.api

import java.time.Instant
import java.util.UUID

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
)

interface ContestApi {
    fun createContest(domainId: String, slug: String, title: String, startAt: Instant, freezeAt: Instant?, endAt: Instant, now: Instant): UUID
    fun register(domainId: String, contestId: UUID, uid: Long, now: Instant): Boolean

    fun createContestWithRules(command: CreateContestCommand): UUID =
        throw UnsupportedOperationException("createContestWithRules not implemented")

    fun listContests(domainId: String): List<ContestRecord> = emptyList()

    fun listContestsPage(domainId: String, offset: Int, limit: Int): List<ContestRecord> =
        listContests(domainId).drop(offset).take(limit)

    fun countContests(domainId: String): Int = listContests(domainId).size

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

    fun createClarification(
        domainId: String,
        contestId: UUID,
        uid: Long,
        visibility: String,
        question: String,
        now: Instant,
    ): ContestClarification = throw UnsupportedOperationException("createClarification not implemented")

    fun answerClarification(
        domainId: String,
        contestId: UUID,
        clarificationId: UUID,
        answer: String,
        now: Instant,
    ): ContestClarification? = null
}
