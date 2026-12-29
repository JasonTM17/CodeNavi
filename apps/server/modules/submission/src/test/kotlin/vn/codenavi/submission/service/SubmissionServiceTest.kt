package vn.codenavi.submission.service

import com.fasterxml.jackson.databind.node.TextNode
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.support.StaticListableBeanFactory
import vn.codenavi.catalog.api.CatalogPage
import vn.codenavi.catalog.api.ProblemReadPort
import vn.codenavi.catalog.api.PublicProblemDetail
import vn.codenavi.catalog.api.SeedProblemCommand
import vn.codenavi.platform.domain.Principal
import vn.codenavi.submission.api.AcceptedSubmission
import vn.codenavi.submission.api.AdmitSubmissionCommand
import vn.codenavi.submission.api.FinalizeRecordCommand
import vn.codenavi.submission.api.SubmissionApi
import vn.codenavi.submission.api.SubmissionDispatch
import vn.codenavi.submission.api.SubmissionJudgeInput
import vn.codenavi.submission.api.SubmissionSummaryView
import vn.codenavi.submission.dto.RejudgeRequestDto
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import java.util.UUID

class SubmissionServiceTest {
    @Test
    fun `rejudge enqueues judging task via SubmissionDispatch`() {
        val now = Instant.parse("2027-01-04T10:00:00Z")
        val recordId = UUID.fromString("01943000-0000-7000-8000-000000000011")
        val oldRev = UUID.fromString("01943000-0000-7000-8000-000000000001")
        val newRev = UUID.fromString("01943000-0000-7000-8000-000000000002")
        val enqueued = mutableListOf<Pair<AdmitSubmissionCommand, AcceptedSubmission>>()

        val dispatch = object : SubmissionDispatch {
            override fun enqueue(command: AdmitSubmissionCommand, accepted: AcceptedSubmission, now: Instant) {
                enqueued += command to accepted
            }
            override fun cancelTask(domainId: String, recordId: UUID, generation: Int, now: Instant) = Unit
        }
        val factory = StaticListableBeanFactory().apply { addBean("dispatch", dispatch) }

        val submissionApi = object : SubmissionApi {
            override fun admit(command: AdmitSubmissionCommand, now: Instant): AcceptedSubmission = error("unused")
            override fun finalizeRecord(command: FinalizeRecordCommand) = false
            override fun existsById(domainId: String, recordId: UUID) = true
            override fun listHistory(domainId: String, uid: Long, limit: Int): List<SubmissionSummaryView> = emptyList()
            override fun findPublicSummary(domainId: String, uid: Long, recordId: UUID): SubmissionSummaryView? = null
            override fun findSummaryById(domainId: String, recordId: UUID): SubmissionSummaryView = SubmissionSummaryView(
                recordId = recordId, pid = 1, purpose = "submit", pillar = "algorithm",
                runtimeId = "python", lifecycle = "finished", verdict = "WA", score = null,
                stars = 0, generation = 2, createdAt = now, revisionId = oldRev,
            )
            override fun findJudgeInput(domainId: String, recordId: UUID, generation: Int) = SubmissionJudgeInput(
                problemId = 1, revisionId = oldRev, mode = "stdin_stdout", runtimeId = "python",
                purpose = "submit", source = "print(1)", customInput = null,
            )
            override fun prepareRejudge(domainId: String, recordId: UUID, newRevisionId: UUID, now: Instant) = 3
            override fun eraseUserPayloads(domainId: String, uid: Long, subjectHash: String, now: Instant) = 0
            override fun createRejudgeBatch(domainId: String, problemId: Int, targetRevId: UUID, requestedBy: Long, reason: String, now: Instant): UUID = error("unused")
        }
        val problemReadPort = object : ProblemReadPort {
            override fun listPublished(domainId: String, afterSortKey: Int?, afterDocId: Int?, limit: Int, pillar: String?) = CatalogPage(emptyList(), null, null)
            override fun findPublishedByDocId(domainId: String, docId: Int): PublicProblemDetail? = null
            override fun isAccessible(domainId: String, docId: Int, includeDrafts: Boolean) = true
            override fun setBookmark(domainId: String, docId: Int, uid: Long, bookmarked: Boolean, now: Instant) = Unit
            override fun isBookmarked(domainId: String, docId: Int, uid: Long) = false
            override fun upsertFromSeed(command: SeedProblemCommand, now: Instant) = Unit
        }

        val service = SubmissionService(
            submissionApi = submissionApi,
            problemReadPort = problemReadPort,
            clock = Clock.fixed(now, ZoneOffset.UTC),
            dispatch = factory.getBeanProvider(SubmissionDispatch::class.java),
        )
        val admin = Principal("default", UUID.randomUUID(), 1L, "admin", setOf("admin"), "cookie")
        val req = RejudgeRequestDto().apply { revisionId = TextNode(newRev.toString()) }
        val response = service.rejudge(admin, recordId, req)

        assertThat(response.generation).isEqualTo(3)
        assertThat(enqueued).hasSize(1)
        assertThat(enqueued.single().first.revisionId).isEqualTo(newRev)
        assertThat(enqueued.single().first.purpose).isEqualTo("rejudge")
        assertThat(enqueued.single().second.generation).isEqualTo(3)
    }
}
