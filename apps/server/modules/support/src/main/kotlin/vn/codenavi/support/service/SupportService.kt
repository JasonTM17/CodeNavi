package vn.codenavi.support.service

import vn.codenavi.platform.domain.ValidationError
import vn.codenavi.support.api.SupportApi
import vn.codenavi.support.api.SupportTicketView
import vn.codenavi.support.domain.TicketSummaryPolicy
import java.time.Instant
import java.util.UUID

/**
 * Use-case layer for learner support tickets.
 */
class SupportService(
    private val supportApi: SupportApi,
) {
    fun createTicket(
        domainId: String,
        uid: Long,
        idempotencyKey: String,
        category: String,
        problemId: Int?,
        recordId: UUID?,
        summary: String,
        now: Instant,
    ): SupportTicketView {
        if (domainId.isBlank()) throw ValidationError("INVALID_DOMAIN_ID")
        if (uid < 1L) throw ValidationError("INVALID_USER_ID")
        if (idempotencyKey.isBlank()) throw ValidationError("INVALID_IDEMPOTENCY_KEY")
        if (category.isBlank()) throw ValidationError("INVALID_CATEGORY")
        val truncatedSummary = TicketSummaryPolicy.truncateSummary(summary)
        return supportApi.createTicket(domainId, uid, idempotencyKey, category, problemId, recordId, truncatedSummary, now)
    }

    fun getTicket(
        domainId: String,
        ticketId: UUID,
        viewerUid: Long,
        isStaff: Boolean,
    ): SupportTicketView {
        if (domainId.isBlank()) throw ValidationError("INVALID_DOMAIN_ID")
        return supportApi.getTicket(domainId, ticketId, viewerUid, isStaff)
    }
}
