package dev.codenavi.app.core.network

import dev.codenavi.app.core.model.SubmissionAcceptedDto
import dev.codenavi.app.core.model.SubmissionHistoryDto

/**
 * Canonical submission surface (`POST /codenavi/api/v1/submissions` and
 * `GET /codenavi/api/v1/submissions`). Kept separate from [ApiClient] so catalog/session callers
 * do not depend on judge plumbing.
 */
interface SubmissionClient {
    suspend fun submit(
        problemId: Int,
        revisionId: String,
        runtimeId: String,
        source: String,
        idempotencyKey: String,
        purpose: String = "submit",
    ): SubmissionAcceptedDto

    suspend fun history(problemId: Int?, page: Int = 1, pageSize: Int = 20): SubmissionHistoryDto
}
