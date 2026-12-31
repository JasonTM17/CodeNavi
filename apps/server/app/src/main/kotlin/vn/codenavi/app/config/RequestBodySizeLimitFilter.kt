package vn.codenavi.app.config

import com.fasterxml.jackson.databind.ObjectMapper
import jakarta.servlet.FilterChain
import jakarta.servlet.ReadListener
import jakarta.servlet.ServletInputStream
import jakarta.servlet.http.HttpServletRequest
import jakarta.servlet.http.HttpServletRequestWrapper
import jakarta.servlet.http.HttpServletResponse
import org.springframework.web.filter.OncePerRequestFilter
import vn.codenavi.platform.domain.PayloadTooLargeError
import vn.codenavi.platform.http.ErrorBody
import vn.codenavi.platform.http.ErrorEnvelope
import vn.codenavi.platform.http.RequestIdFilter
import java.io.BufferedReader
import java.io.ByteArrayInputStream
import java.io.InputStreamReader
import java.nio.charset.Charset
import java.nio.charset.StandardCharsets

/**
 * C20: pre-parse request body cap. Rejects oversized `Content-Length` immediately with a JSON
 * `413 PAYLOAD_TOO_LARGE` (no-store), rejects unexpected `Content-Encoding`, and bounds both
 * `getInputStream()` and `getReader()` so chunked bodies cannot bypass the cap into Jackson.
 */
class RequestBodySizeLimitFilter(
    private val maxBytes: Long,
    private val mapper: ObjectMapper,
) : OncePerRequestFilter() {

    override fun doFilterInternal(
        request: HttpServletRequest,
        response: HttpServletResponse,
        filterChain: FilterChain,
    ) {
        val contentEncoding = request.getHeader("Content-Encoding")?.trim()?.lowercase()
        if (!contentEncoding.isNullOrEmpty() && contentEncoding != "identity") {
            writeError(request, response, HttpServletResponse.SC_BAD_REQUEST, "UNSUPPORTED_CONTENT_ENCODING")
            return
        }
        val contentLength = request.contentLengthLong
        if (contentLength > maxBytes) {
            writeError(request, response, HttpServletResponse.SC_REQUEST_ENTITY_TOO_LARGE, "PAYLOAD_TOO_LARGE")
            return
        }
        val wrapped = BoundedBodyRequest(request, maxBytes)
        try {
            filterChain.doFilter(wrapped, response)
        } catch (ex: PayloadTooLargeError) {
            if (!response.isCommitted) {
                writeError(request, response, HttpServletResponse.SC_REQUEST_ENTITY_TOO_LARGE, "PAYLOAD_TOO_LARGE")
            } else {
                throw ex
            }
        } catch (ex: Exception) {
            val cause = generateSequence<Throwable>(ex) { it.cause }.firstOrNull { it is PayloadTooLargeError }
            if (cause != null && !response.isCommitted) {
                writeError(request, response, HttpServletResponse.SC_REQUEST_ENTITY_TOO_LARGE, "PAYLOAD_TOO_LARGE")
            } else {
                throw ex
            }
        }
    }

    private fun writeError(
        request: HttpServletRequest,
        response: HttpServletResponse,
        status: Int,
        code: String,
    ) {
        val reqId = request.getAttribute(RequestIdFilter.ATTR) as? String
        response.status = status
        response.contentType = "application/json; charset=utf-8"
        response.setHeader("Cache-Control", "no-store")
        response.writer.write(mapper.writeValueAsString(ErrorEnvelope(ErrorBody(code, reqId))))
    }

    private class BoundedBodyRequest(
        request: HttpServletRequest,
        private val maxBytes: Long,
    ) : HttpServletRequestWrapper(request) {
        private var cachedStream: ServletInputStream? = null
        private var cachedReader: BufferedReader? = null

        override fun getInputStream(): ServletInputStream {
            cachedStream?.let { return it }
            val bounded = BoundedServletInputStream(super.getInputStream(), maxBytes)
            cachedStream = bounded
            return bounded
        }

        override fun getReader(): BufferedReader {
            cachedReader?.let { return it }
            val charset: Charset = try {
                characterEncoding?.let { Charset.forName(it) } ?: StandardCharsets.UTF_8
            } catch (_: Exception) {
                StandardCharsets.UTF_8
            }
            val reader = BufferedReader(InputStreamReader(getInputStream(), charset))
            cachedReader = reader
            return reader
        }
    }

    private class BoundedServletInputStream(
        private val delegate: ServletInputStream,
        private val maxBytes: Long,
    ) : ServletInputStream() {
        private var count = 0L

        private fun check(extra: Int) {
            if (extra <= 0) return
            count += extra
            if (count > maxBytes) throw PayloadTooLargeError("PAYLOAD_TOO_LARGE")
        }

        override fun read(): Int {
            val value = delegate.read()
            if (value >= 0) check(1)
            return value
        }

        override fun read(b: ByteArray, off: Int, len: Int): Int {
            val read = delegate.read(b, off, len)
            if (read > 0) check(read)
            return read
        }

        override fun available(): Int = delegate.available()
        override fun isFinished(): Boolean = delegate.isFinished
        override fun isReady(): Boolean = delegate.isReady
        override fun setReadListener(readListener: ReadListener) = delegate.setReadListener(readListener)
    }
}
