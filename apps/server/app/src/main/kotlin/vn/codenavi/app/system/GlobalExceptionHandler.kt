package vn.codenavi.app.system

import jakarta.servlet.http.HttpServletRequest
import org.slf4j.LoggerFactory
import org.springframework.dao.CannotAcquireLockException
import org.springframework.http.HttpHeaders
import org.springframework.http.HttpStatus
import org.springframework.http.ResponseEntity
import org.springframework.http.converter.HttpMessageNotReadableException
import org.springframework.web.HttpMediaTypeNotSupportedException
import org.springframework.web.HttpRequestMethodNotSupportedException
import org.springframework.web.bind.MethodArgumentNotValidException
import org.springframework.web.bind.MissingServletRequestParameterException
import org.springframework.web.bind.annotation.ExceptionHandler
import org.springframework.web.bind.annotation.RestControllerAdvice
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException
import org.springframework.web.servlet.NoHandlerFoundException
import org.springframework.web.servlet.resource.NoResourceFoundException
import vn.codenavi.platform.domain.DomainError
import vn.codenavi.platform.http.ErrorBody
import vn.codenavi.platform.http.ErrorEnvelope
import vn.codenavi.platform.http.RequestIdFilter
import vn.codenavi.platform.postgres.PgErrors

@RestControllerAdvice
class GlobalExceptionHandler {
    private val log = LoggerFactory.getLogger(javaClass)

    @ExceptionHandler(DomainError::class)
    fun handleDomain(ex: DomainError, request: HttpServletRequest): ResponseEntity<ErrorEnvelope> =
        errorResponse(
            HttpStatus.resolve(ex.httpStatus) ?: HttpStatus.INTERNAL_SERVER_ERROR,
            ErrorBody(ex.code, requestId(request)),
        )

    @ExceptionHandler(HttpMessageNotReadableException::class)
    fun handleUnreadable(ex: HttpMessageNotReadableException, request: HttpServletRequest): ResponseEntity<ErrorEnvelope> {
        val reqId = requestId(request)
        // C20: never mask a pre-parse body-cap violation as INVALID_JSON.
        if (isPayloadTooLarge(ex)) {
            return errorResponse(HttpStatus.PAYLOAD_TOO_LARGE, ErrorBody("PAYLOAD_TOO_LARGE", reqId))
        }
        return errorResponse(HttpStatus.BAD_REQUEST, ErrorBody("INVALID_JSON", reqId))
    }

    private fun isPayloadTooLarge(ex: Throwable): Boolean {
        var cause: Throwable? = ex
        while (cause != null) {
            if (cause is vn.codenavi.platform.domain.PayloadTooLargeError) return true
            if (cause.message?.contains("PAYLOAD_TOO_LARGE") == true) return true
            cause = cause.cause
        }
        return false
    }

    @ExceptionHandler(
        MethodArgumentNotValidException::class,
        MethodArgumentTypeMismatchException::class,
        MissingServletRequestParameterException::class,
    )
    fun handleValidation(request: HttpServletRequest): ResponseEntity<ErrorEnvelope> =
        errorResponse(HttpStatus.BAD_REQUEST, ErrorBody("INVALID_INPUT", requestId(request)))

    @ExceptionHandler(NoHandlerFoundException::class, NoResourceFoundException::class)
    fun handleNotFound(request: HttpServletRequest): ResponseEntity<ErrorEnvelope> =
        errorResponse(HttpStatus.NOT_FOUND, ErrorBody("NOT_FOUND", requestId(request)))

    @ExceptionHandler(HttpRequestMethodNotSupportedException::class)
    fun handleMethodNotAllowed(request: HttpServletRequest): ResponseEntity<ErrorEnvelope> =
        errorResponse(HttpStatus.METHOD_NOT_ALLOWED, ErrorBody("METHOD_NOT_ALLOWED", requestId(request)))

    @ExceptionHandler(HttpMediaTypeNotSupportedException::class)
    fun handleUnsupportedMediaType(request: HttpServletRequest): ResponseEntity<ErrorEnvelope> =
        errorResponse(HttpStatus.UNSUPPORTED_MEDIA_TYPE, ErrorBody("UNSUPPORTED_MEDIA_TYPE", requestId(request)))

    @ExceptionHandler(CannotAcquireLockException::class)
    fun handleLockBusy(request: HttpServletRequest): ResponseEntity<ErrorEnvelope> =
        errorResponse(
            HttpStatus.CONFLICT,
            ErrorBody("PUBLICATION_BUSY", requestId(request)),
            "Retry-After" to "1",
        )

    @ExceptionHandler(Exception::class)
    fun handleUnexpected(ex: Exception, request: HttpServletRequest): ResponseEntity<ErrorEnvelope> {
        val reqId = requestId(request)
        if (PgErrors.isLockNotAvailable(ex)) {
            return errorResponse(
                HttpStatus.CONFLICT,
                ErrorBody("PUBLICATION_BUSY", reqId),
                "Retry-After" to "1",
            )
        }
        // C27: never log raw exception messages/stack traces that can carry SQL binds or payloads.
        log.error(
            "Unhandled request error requestId={} errorType={}",
            reqId,
            ex.javaClass.simpleName,
        )
        return errorResponse(HttpStatus.INTERNAL_SERVER_ERROR, ErrorBody("INTERNAL_ERROR", reqId))
    }

    private fun requestId(request: HttpServletRequest): String? =
        request.getAttribute(RequestIdFilter.ATTR) as? String

    /**
     * C21: every error envelope is non-cacheable, including validation, auth, and lock-busy paths.
     */
    private fun errorResponse(
        status: HttpStatus,
        body: ErrorBody,
        vararg headers: Pair<String, String>,
    ): ResponseEntity<ErrorEnvelope> {
        val builder = ResponseEntity.status(status)
            .header(HttpHeaders.CACHE_CONTROL, "no-store")
        headers.forEach { (name, value) -> builder.header(name, value) }
        return builder.body(ErrorEnvelope(body))
    }
}
