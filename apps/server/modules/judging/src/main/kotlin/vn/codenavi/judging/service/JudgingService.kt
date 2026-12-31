package vn.codenavi.judging.service

import org.springframework.stereotype.Service
import vn.codenavi.judging.api.CertificationApi
import vn.codenavi.judging.api.JudgingApi
import vn.codenavi.judging.domain.CapabilityProjection
import vn.codenavi.judging.domain.PublicCapability
import vn.codenavi.judging.dto.CapabilitiesResponse
import vn.codenavi.judging.dto.CapabilityDto
import vn.codenavi.judging.dto.HistoryPageDto
import vn.codenavi.judging.dto.OperationsOverviewResponse
import vn.codenavi.judging.dto.OwnSubmissionRowDto
import vn.codenavi.platform.domain.ForbiddenError
import vn.codenavi.platform.domain.Principal
import vn.codenavi.submission.api.SubmissionApi
import vn.codenavi.submission.api.SubmissionCountReadPort
import java.time.Clock

@Service
class JudgingService(
    private val judgingApi: JudgingApi,
    private val submissionApi: SubmissionApi,
    private val submissionCountReadPort: SubmissionCountReadPort,
    private val clock: Clock,
    private val certificationApi: CertificationApi,
) {
    fun capabilities(): CapabilitiesResponse {
        val caps = CapabilityProjection.fromLive(
            judgingApi.listAllLiveCapabilities(clock.instant()),
            certificationApi.listActiveAttestations(),
        )
        return CapabilitiesResponse(contractVersion = 1, capabilities = caps.map(::toDto))
    }

    fun operations(principal: Principal): OperationsOverviewResponse {
        if (!principal.isOperationalStaff() && !principal.isJudge()) {
            throw ForbiddenError("PERMISSION_DENIED")
        }
        val now = clock.instant()
        val capabilities = CapabilityProjection.fromLive(
            judgingApi.listAllLiveCapabilities(now),
            certificationApi.listActiveAttestations(),
        )
        val history = submissionApi.listHistory(principal.domainId, principal.uid, HISTORY_PAGE_SIZE)
        val total = submissionCountReadPort.countUserRecords(principal.domainId, principal.uid)
        val activeValidations = judgingApi.countActiveTasks(principal.domainId)
        val limitations = if (capabilities.none { it.customRunAvailable }) listOf("CUSTOM_INPUT_NOT_CERTIFIED") else emptyList()
        return OperationsOverviewResponse(
            capabilities = capabilities.map(::toDto),
            ownRecentSubmissions = HistoryPageDto(
                items = history.map { row ->
                    OwnSubmissionRowDto(
                        recordId = row.recordId,
                        problemId = row.pid,
                        purpose = row.purpose,
                        pillar = row.pillar,
                        runtimeId = row.runtimeId,
                        lifecycle = row.lifecycle,
                        verdict = row.verdict,
                        score = row.score,
                        stars = row.stars,
                        generation = row.generation,
                        createdAt = row.createdAt,
                    )
                },
                page = 1,
                pageSize = HISTORY_PAGE_SIZE,
                total = total,
            ),
            activeValidations = activeValidations,
            limitations = limitations,
        )
    }

    private fun toDto(capability: PublicCapability): CapabilityDto = CapabilityDto(
        mode = capability.mode,
        runtimeId = capability.runtimeId,
        available = capability.available,
        version = capability.version,
        customRunAvailable = capability.customRunAvailable,
    )

    companion object {
        private const val HISTORY_PAGE_SIZE = 20
    }
}
