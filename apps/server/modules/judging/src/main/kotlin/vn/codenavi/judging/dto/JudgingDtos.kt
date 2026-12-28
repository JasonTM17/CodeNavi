package vn.codenavi.judging.dto

import java.math.BigDecimal
import java.time.Instant
import java.util.UUID

data class CapabilityDto(
    val mode: String,
    val runtimeId: String,
    val available: Boolean,
    val version: String,
    val customRunAvailable: Boolean,
)

data class CapabilitiesResponse(
    val contractVersion: Int = 1,
    val capabilities: List<CapabilityDto>,
)

/** Owner-scoped submission metadata for the operator console; never carries source code or results. */
data class OwnSubmissionRowDto(
    val recordId: UUID,
    val problemId: Int,
    val purpose: String,
    val pillar: String,
    val runtimeId: String,
    val lifecycle: String,
    val verdict: String?,
    val score: BigDecimal?,
    val stars: Int?,
    val generation: Int,
    val createdAt: Instant,
)

data class HistoryPageDto(
    val items: List<OwnSubmissionRowDto>,
    val page: Int,
    val pageSize: Int,
    val total: Int,
)

data class OperationsOverviewResponse(
    val capabilities: List<CapabilityDto>,
    val ownRecentSubmissions: HistoryPageDto,
    val activeValidations: Int,
    val limitations: List<String>,
)
