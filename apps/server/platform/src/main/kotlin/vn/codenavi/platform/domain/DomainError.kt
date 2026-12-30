package vn.codenavi.platform.domain

/**
 * Typed domain error mapped cleanly to the stable HTTP envelope { error: { code, requestId } }.
 */
open class DomainError(
    val code: String,
    val httpStatus: Int,
    override val message: String = code,
    val retryable: Boolean = false,
    cause: Throwable? = null,
) : RuntimeException(message, cause)

class UnauthorizedError(code: String = "AUTH_REQUIRED") : DomainError(code, 401)
class ForbiddenError(code: String = "FORBIDDEN") : DomainError(code, 403)
class NotFoundError(code: String = "NOT_FOUND") : DomainError(code, 404)
class ConflictError(code: String) : DomainError(code, 409)
class PayloadTooLargeError(code: String = "PAYLOAD_TOO_LARGE") : DomainError(code, 413)
class ValidationError(code: String = "INVALID_INPUT", message: String = code) : DomainError(code, 400, message)
class RateLimitedError(code: String = "RATE_LIMITED") : DomainError(code, 429, retryable = true)
class ServiceUnavailableError(code: String = "STORE_NOT_READY") : DomainError(code, 503, retryable = true)
