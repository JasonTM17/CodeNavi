package vn.codenavi.app

import com.fasterxml.jackson.databind.ObjectMapper
import jakarta.servlet.FilterChain
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.springframework.mock.web.MockHttpServletRequest
import org.springframework.mock.web.MockHttpServletResponse
import vn.codenavi.app.config.RequestBodySizeLimitFilter

class RequestBodySizeLimitFilterTest {
    private val mapper = ObjectMapper()

    @Test
    fun `oversized content length is rejected fast with 413 json and no-store`() {
        val request = MockHttpServletRequest("POST", "/codenavi/api/v1/tutor/ask").apply {
            setContent(ByteArray(64))
        }
        val response = MockHttpServletResponse()
        var chainCalled = false
        val filter = RequestBodySizeLimitFilter(maxBytes = 16, mapper = mapper)
        filter.doFilter(request, response, FilterChain { _, _ -> chainCalled = true })
        assertThat(chainCalled).isFalse()
        assertThat(response.status).isEqualTo(413)
        assertThat(response.getHeader("Cache-Control")).isEqualTo("no-store")
        assertThat(response.contentAsString).contains("PAYLOAD_TOO_LARGE")
    }

    @Test
    fun `unexpected content encoding is rejected before parsing`() {
        val request = MockHttpServletRequest("POST", "/codenavi/api/v1/tutor/ask").apply {
            addHeader("Content-Encoding", "gzip")
        }
        val response = MockHttpServletResponse()
        val filter = RequestBodySizeLimitFilter(maxBytes = 1024, mapper = mapper)
        filter.doFilter(request, response, FilterChain { _, _ -> })
        assertThat(response.status).isEqualTo(400)
        assertThat(response.contentAsString).contains("UNSUPPORTED_CONTENT_ENCODING")
    }

    @Test
    fun `chunked body overflow through reader is bounded and mapped to 413`() {
        val request = object : MockHttpServletRequest("POST", "/codenavi/api/v1/learning/drafts") {
            override fun getContentLength(): Int = -1
            override fun getContentLengthLong(): Long = -1L
        }.apply {
            setContentType("application/json")
            setContent("""{"x":"${"a".repeat(64)}"}""".toByteArray())
        }
        val response = MockHttpServletResponse()
        val filter = RequestBodySizeLimitFilter(maxBytes = 16, mapper = mapper)
        filter.doFilter(
            request,
            response,
            FilterChain { req, _ ->
                try {
                    req.reader.readText()
                } catch (ex: Exception) {
                    throw IllegalStateException("wrapped body read failure", ex)
                }
            },
        )
        assertThat(response.status).isEqualTo(413)
        assertThat(response.getHeader("Cache-Control")).isEqualTo("no-store")
        assertThat(response.contentAsString).contains("PAYLOAD_TOO_LARGE")
    }
}
