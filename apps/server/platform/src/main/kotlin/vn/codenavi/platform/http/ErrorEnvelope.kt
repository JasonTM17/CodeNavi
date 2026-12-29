package vn.codenavi.platform.http

/**
 * Canonical HTTP error envelope matching CodeNavi v1 API contracts.
 * Enforces canonical CSRF error code `CSRF_INVALID` (rejects legacy `CSRF`).
 */
data class ErrorBody(
    val code: String,
    val requestId: String? = null,
) {
    init {
        require(code != LEGACY_CSRF_CODE) {
            "Legacy CSRF error code '$LEGACY_CSRF_CODE' is forbidden on wire; use '$CANONICAL_CSRF_CODE'"
        }
    }

    companion object {
        const val CANONICAL_CSRF_CODE = "CSRF_INVALID"
        const val LEGACY_CSRF_CODE = "CSRF"
    }
}

data class ErrorEnvelope(
    val error: ErrorBody,
)
