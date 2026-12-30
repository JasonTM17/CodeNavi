package vn.codenavi.app.system

import jakarta.servlet.http.HttpServletRequest
import org.slf4j.LoggerFactory
import org.springframework.dao.CannotAcquireLockException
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
    fun handleDomain(ex: DomainError, request: HttpServletRequest): ResponseEntity<ErrorEnvelope> {
        val reqId = request.getAttribute(RequestIdFilter.ATTR) as? String
        return ResponseEntity.status(ex.httpStatus).body(ErrorEnvelope(ErrorBody(ex.code, reqId)))
    }

    @ExceptionHandler(HttpMessageNotReadableException::class)
    fun handleUnreadable(request: HttpServletRequest): ResponseEntity<ErrorEnvelope> {
        val reqId = request.getAttribute(RequestIdFilter.ATTR) as? String
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorEnvelope(ErrorBody("INVALID_JSON", reqId)))
    }

    @ExceptionHandler(
        MethodArgumentNotValidException::class,
        MethodArgumentTypeMismatchException::class,
        MissingServletRequestParameterException::class,
    )
    fun handleValidation(request: HttpServletRequest): ResponseEntity<ErrorEnvelope> {
        val reqId = request.getAttribute(RequestIdFilter.ATTR) as? String
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorEnvelope(ErrorBody("INVALID_INPUT", reqId)))
    }

    @ExceptionHandler(NoHandlerFoundException::class, NoResourceFoundException::class)
    fun handleNotFound(request: HttpServletRequest): ResponseEntity<ErrorEnvelope> {
        val reqId = request.getAttribute(RequestIdFilter.ATTR) as? String
        return ResponseEntity.status(HttpStatus.NOT_FOUND).body(ErrorEnvelope(ErrorBody("NOT_FOUND", reqId)))
    }

    @ExceptionHandler(HttpRequestMethodNotSupportedException::class)
    fun handleMethodNotAllowed(request: HttpServletRequest): ResponseEntity<ErrorEnvelope> {
        val reqId = request.getAttribute(RequestIdFilter.ATTR) as? String
        return ResponseEntity.status(HttpStatus.METHOD_NOT_ALLOWED).body(ErrorEnvelope(ErrorBody("METHOD_NOT_ALLOWED", reqId)))
    }

    @ExceptionHandler(HttpMediaTypeNotSupportedException::class)
    fun handleUnsupportedMediaType(request: HttpServletRequest): ResponseEntity<ErrorEnvelope> {
        val reqId = request.getAttribute(RequestIdFilter.ATTR) as? String
        return ResponseEntity.status(HttpStatus.UNSUPPORTED_MEDIA_TYPE)
            .body(ErrorEnvelope(ErrorBody("UNSUPPORTED_MEDIA_TYPE", reqId)))
    }

    @ExceptionHandler(CannotAcquireLockException::class)
    fun handleLockBusy(request: HttpServletRequest): ResponseEntity<ErrorEnvelope> {
        val reqId = request.getAttribute(RequestIdFilter.ATTR) as? String
        return ResponseEntity.status(HttpStatus.CONFLICT)
            .header("Retry-After", "1")
            .body(ErrorEnvelope(ErrorBody("PUBLICATION_BUSY", reqId)))
    }

    @ExceptionHandler(Exception::class)
    fun handleUnexpected(ex: Exception, request: HttpServletRequest): ResponseEntity<ErrorEnvelope> {
        val reqId = request.getAttribute(RequestIdFilter.ATTR) as? String
        if (PgErrors.isLockNotAvailable(ex)) {
            return ResponseEntity.status(HttpStatus.CONFLICT)
                .header("Retry-After", "1")
                .body(ErrorEnvelope(ErrorBody("PUBLICATION_BUSY", reqId)))
        }
        log.error("Unhandled request error requestId={}", reqId, ex)
        return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR)
            .body(ErrorEnvelope(ErrorBody("INTERNAL_ERROR", reqId)))
    }
}
