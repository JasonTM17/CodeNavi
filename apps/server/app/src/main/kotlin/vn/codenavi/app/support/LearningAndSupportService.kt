package vn.codenavi.app.support

import org.springframework.stereotype.Service
import vn.codenavi.learning.api.DraftSyncResult as LearningDraftSyncResult
import vn.codenavi.learning.service.LearningService
import vn.codenavi.support.api.SupportTicketView as ModuleSupportTicketView
import vn.codenavi.support.service.SupportService
import java.time.Instant
import java.util.UUID

@Deprecated("Use vn.codenavi.learning.api.DraftSyncResult directly")
sealed interface DraftSyncResult {
    @Deprecated("Use vn.codenavi.learning.api.DraftSyncResult.Saved directly")
    data class Saved(val version: Long, val content: String) : DraftSyncResult

    @Deprecated("Use vn.codenavi.learning.api.DraftSyncResult.Conflict directly")
    data class Conflict(
        val serverVersion: Long,
        val serverContent: String,
        val clientCandidateContent: String,
        val deleted: Boolean,
    ) : DraftSyncResult
}

@Deprecated("Use vn.codenavi.support.api.SupportTicketView directly")
data class SupportTicketView(
    val id: UUID,
    val domainId: String,
    val uid: Long,
    val category: String,
    val status: String,
    val problemId: Int?,
    val summary: String,
    val createdAt: Instant,
)

/**
 * Thin delegating facade over `:modules:learning` and `:modules:support`.
 * Kept temporarily so existing callers and integration tests compile without modifying `AppConfiguration.kt`.
 */
@Deprecated("Inject LearningService and SupportService directly from :modules:learning and :modules:support")
@Service
open class LearningAndSupportService(
    private val learningService: LearningService,
    private val supportService: SupportService,
) {
    open fun syncDraft(
        domainId: String,
        uid: Long,
        problemId: Int,
        language: String,
        revisionId: UUID,
        baseVersion: Long,
        content: String,
        now: Instant,
    ): DraftSyncResult = when (
        val result = learningService.syncDraft(domainId, uid, problemId, language, revisionId, baseVersion, content, now)
    ) {
        is LearningDraftSyncResult.Saved -> DraftSyncResult.Saved(result.version, result.content)
        is LearningDraftSyncResult.Conflict -> DraftSyncResult.Conflict(
            serverVersion = result.serverVersion,
            serverContent = result.serverContent,
            clientCandidateContent = result.clientCandidateContent,
            deleted = result.deleted,
        )
    }

    open fun deleteDraft(
        domainId: String,
        uid: Long,
        problemId: Int,
        language: String,
        revisionId: UUID,
        baseVersion: Long,
        now: Instant,
    ): Boolean = learningService.deleteDraft(domainId, uid, problemId, language, revisionId, baseVersion, now)

    open fun savePreferences(
        domainId: String,
        uid: Long,
        settingsJson: String,
        baseVersion: Long,
        now: Instant,
    ): Long? = learningService.savePreferences(domainId, uid, settingsJson, baseVersion, now)

    open fun getPreferences(domainId: String, uid: Long): Pair<Long, String>? =
        learningService.getPreferences(domainId, uid)?.let { it.version to it.settingsJson }

    open fun createTicket(
        domainId: String,
        uid: Long,
        idempotencyKey: String,
        category: String,
        problemId: Int?,
        recordId: UUID?,
        summary: String,
        now: Instant,
    ): SupportTicketView = supportService.createTicket(
        domainId, uid, idempotencyKey, category, problemId, recordId, summary, now,
    ).toLegacyView()

    open fun getTicket(domainId: String, ticketId: UUID, viewerUid: Long, isStaff: Boolean): SupportTicketView =
        supportService.getTicket(domainId, ticketId, viewerUid, isStaff).toLegacyView()

    private fun ModuleSupportTicketView.toLegacyView(): SupportTicketView = SupportTicketView(
        id = id,
        domainId = domainId,
        uid = uid,
        category = category,
        status = status,
        problemId = problemId,
        summary = summary,
        createdAt = createdAt,
    )
}
