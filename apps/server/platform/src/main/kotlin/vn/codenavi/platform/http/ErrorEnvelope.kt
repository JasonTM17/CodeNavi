package vn.codenavi.platform.http

/**
 * Matches apps/api/src/platform/http/response.ts error contract exactly.
 */
data class ErrorBody(
    val code: String,
    val requestId: String? = null,
)

data class ErrorEnvelope(
    val error: ErrorBody,
)
