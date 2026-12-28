package vn.codenavi.contest.api

import java.time.Instant
import java.util.UUID

interface ContestApi {
    fun createContest(domainId: String, slug: String, title: String, startAt: Instant, freezeAt: Instant?, endAt: Instant, now: Instant): UUID
    fun register(domainId: String, contestId: UUID, uid: Long, now: Instant): Boolean
}
