package vn.codenavi.support.service

import vn.codenavi.audit.api.AuditEntryCommand
import vn.codenavi.audit.api.AuditPort
import vn.codenavi.platform.domain.ForbiddenError
import vn.codenavi.platform.domain.NotFoundError
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.UnauthorizedError
import vn.codenavi.platform.domain.ValidationError
import vn.codenavi.support.api.SupportApi
import vn.codenavi.support.api.SupportTicketView
import vn.codenavi.support.domain.TicketStatusPolicy
import vn.codenavi.support.domain.TicketSummaryPolicy
import vn.codenavi.support.dto.CreateTicketRequest
import vn.codenavi.support.dto.SupportTicketListResponse
import vn.codenavi.support.dto.SupportTicketResponse
import vn.codenavi.support.dto.UpdateTicketStatusRequest
import java.time.Clock
import java.time.Instant
import java.util.UUID

/**
 * Use-case layer for learner support tickets and staff triage/resolution.
 */
class SupportService(
    private val supportApi: SupportApi,
    private val clock: Clock = Clock.systemUTC(),
    private val recordOwnershipChecker: ((String, Long, UUID) -> Boolean)? = null,
    private val auditPort: AuditPort? = null,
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
        revisionId: UUID? = null,
    ): SupportTicketView {
        if (domainId.isBlank()) throw ValidationError("INVALID_DOMAIN_ID")
        if (uid < 1L) throw ValidationError("INVALID_USER_ID")
        if (idempotencyKey.isBlank() || idempotencyKey.length > TicketStatusPolicy.MAX_IDEMPOTENCY_KEY_LENGTH) {
            throw ValidationError("INVALID_IDEMPOTENCY_KEY")
        }
        val normalizedCategory = category.trim().lowercase()
        if (!TicketStatusPolicy.isValidCategory(normalizedCategory)) throw ValidationError("INVALID_CATEGORY")
        if (problemId != null && problemId < 1) throw ValidationError("INVALID_PROBLEM_ID")
        val trimmedSummary = summary.trim()
        if (trimmedSummary.isEmpty()) throw ValidationError("INVALID_SUMMARY")
        val truncatedSummary = TicketSummaryPolicy.truncateSummary(trimmedSummary)
        if (recordId != null && recordOwnershipChecker?.invoke(domainId, uid, recordId) == false) {
            throw NotFoundError("RECORD_NOT_FOUND")
        }
        return supportApi.createTicket(
            domainId = domainId,
            uid = uid,
            idempotencyKey = idempotencyKey.trim(),
            category = normalizedCategory,
            problemId = problemId,
            recordId = recordId,
            summary = truncatedSummary,
            now = now,
            revisionId = revisionId,
        )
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

    fun createTicket(principal: Principal?, request: CreateTicketRequest?): SupportTicketResponse {
        val p = requireAuthenticated(principal)
        val req = request ?: throw ValidationError("INVALID_JSON")
        val view = createTicket(
            domainId = p.domainId,
            uid = p.uid,
            idempotencyKey = req.idempotencyKey,
            category = req.category,
            problemId = req.problemId,
            recordId = req.recordId,
            summary = req.summary,
            now = clock.instant(),
            revisionId = req.revisionId,
        )
        return view.toResponse(includeInternalNote = false)
    }

    fun listTickets(
        principal: Principal?,
        statusRaw: String?,
        limitRaw: String?,
    ): SupportTicketListResponse {
        val p = requireAuthenticated(principal)
        val status = statusRaw?.trim()?.lowercase()?.takeIf { it.isNotEmpty() }
        if (status != null && !TicketStatusPolicy.isValidStatus(status)) {
            throw ValidationError("INVALID_TICKET_STATUS")
        }
        val limit = parseLimit(limitRaw)
        val staff = p.isOperationalStaff()
        val items = supportApi.listTickets(
            domainId = p.domainId,
            viewerUid = p.uid,
            isStaff = staff,
            status = status,
            limit = limit,
        ).map { it.toResponse(includeInternalNote = staff) }
        return SupportTicketListResponse(items = items, limit = limit)
    }

    fun getTicket(principal: Principal?, ticketIdRaw: String): SupportTicketResponse {
        val p = requireAuthenticated(principal)
        val ticketId = parseTicketId(ticketIdRaw)
        val staff = p.isOperationalStaff()
        return getTicket(p.domainId, ticketId, p.uid, staff).toResponse(includeInternalNote = staff)
    }

    fun updateTicketStatus(
        principal: Principal?,
        ticketIdRaw: String,
        request: UpdateTicketStatusRequest?,
    ): SupportTicketResponse {
        val p = requireAuthenticated(principal)
        if (!p.isOperationalStaff()) throw ForbiddenError("PERMISSION_DENIED")
        val ticketId = parseTicketId(ticketIdRaw)
        val req = request ?: throw ValidationError("INVALID_JSON")
        val status = req.status.trim().lowercase()
        if (!TicketStatusPolicy.isValidStatus(status)) throw ValidationError("INVALID_TICKET_STATUS")
        val note = req.resolutionNote?.trim()?.takeIf { it.isNotEmpty() }?.let {
            TicketSummaryPolicy.truncateSummary(it, TicketStatusPolicy.MAX_RESOLUTION_NOTE_CODE_POINTS)
        }
        val internalNote = req.internalNote?.trim()?.takeIf { it.isNotEmpty() }?.let {
            TicketSummaryPolicy.truncateSummary(it, TicketStatusPolicy.MAX_INTERNAL_NOTE_CODE_POINTS)
        }
        val now = clock.instant()
        val updated = supportApi.updateTicketStatus(
            domainId = p.domainId,
            ticketId = ticketId,
            status = status,
            resolutionNote = note,
            internalNote = internalNote,
            revisionId = req.revisionId,
            now = now,
        )
        auditPort?.append(
            AuditEntryCommand(
                domainId = p.domainId,
                actorUid = p.uid,
                actorRole = p.roles.sorted().firstOrNull() ?: "staff",
                action = "support.ticket.status_update",
                targetType = "support_ticket",
                targetId = ticketId.toString(),
                metadata = mapOf("status" to status),
            ),
            now,
        )
        return updated.toResponse(includeInternalNote = true)
    }

    private fun requireAuthenticated(principal: Principal?): Principal =
        principal ?: throw UnauthorizedError("AUTHENTICATION_REQUIRED")

    private fun parseTicketId(raw: String): UUID = try {
        UUID.fromString(raw)
    } catch (_: IllegalArgumentException) {
        throw ValidationError("INVALID_TICKET_ID")
    }

    private fun parseLimit(raw: String?): Int {
        if (raw == null) return DEFAULT_LIST_LIMIT
        if (!POSITIVE_INT_PATTERN.matches(raw)) throw ValidationError("INVALID_LIMIT")
        val value = raw.toIntOrNull() ?: throw ValidationError("INVALID_LIMIT")
        if (value !in 1..MAX_LIST_LIMIT) throw ValidationError("INVALID_LIMIT")
        return value
    }

    private fun SupportTicketView.toResponse(includeInternalNote: Boolean = false): SupportTicketResponse = SupportTicketResponse(
        id = id,
        domainId = domainId,
        uid = uid,
        category = category,
        status = status,
        problemId = problemId,
        revisionId = revisionId,
        recordId = recordId,
        summary = summary,
        resolutionNote = resolutionNote,
        internalNote = if (includeInternalNote) internalNote else null,
        createdAt = createdAt,
        updatedAt = updatedAt,
    )

    companion object {
        private const val DEFAULT_LIST_LIMIT = 50
        private const val MAX_LIST_LIMIT = 100
        private val POSITIVE_INT_PATTERN = Regex("^[1-9][0-9]{0,8}$")
    }
}
