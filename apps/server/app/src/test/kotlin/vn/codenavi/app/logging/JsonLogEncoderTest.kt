package vn.codenavi.app.logging

import ch.qos.logback.classic.Level
import ch.qos.logback.classic.LoggerContext
import ch.qos.logback.classic.spi.LoggingEvent
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.slf4j.MDC

class JsonLogEncoderTest {

    @Test
    fun `json logs carry requestId and traceparent MDC and redact secrets, PII and learner source`() {
        val context = org.slf4j.LoggerFactory.getILoggerFactory() as LoggerContext
        val logger = context.getLogger("vn.codenavi.test")
        MDC.put("requestId", "req-12345678")
        MDC.put("traceparent", "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01")
        try {
            val event = LoggingEvent(
                "vn.codenavi.test",
                logger,
                Level.INFO,
                "Authorization: Bearer tok_live_canary_abc123 Cookie: codenavi_sid=session-secret " +
                    "password=Sup3rSecret!canary email=hocvien.canary@example.edu.vn " +
                    "sourceCode=CANARY_SECRET_CODE_9f3a",
                Throwable(Throwable("SQL bind CANARY_SECRET_CODE_9f3a")),
                emptyArray(),
            )
            val encoder = JsonLogEncoder()
            encoder.start()
            val output = String(encoder.encode(event), Charsets.UTF_8).trim()
            assertThat(output).startsWith("{").endsWith("}")
            assertThat(output).contains("\"requestId\":\"req-12345678\"")
            assertThat(output).contains("\"traceparent\":\"00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01\"")
            assertThat(output).contains("\"level\":\"INFO\"")
            assertThat(output).contains("java.lang.Throwable")
            for (forbidden in listOf(
                "tok_live_canary_abc123",
                "session-secret",
                "Sup3rSecret!canary",
                "hocvien.canary@example.edu.vn",
                "CANARY_SECRET_CODE_9f3a",
                "SQL bind",
            )) {
                assertThat(output).doesNotContain(forbidden)
            }
        } finally {
            MDC.clear()
        }
    }

    @Test
    fun `redactor masks bearer tokens, cookies, passwords, emails and fenced source`() {
        val input = "Bearer abc.def.ghi codenavi_sid=sid123 codenavi_csrf=csrf123 password: hunter2 " +
            "email user@example.com```cpp\nint main() { return 0; }\n```"
        val redacted = LogRedactor.redact(input)
        for (forbidden in listOf("abc.def.ghi", "sid123", "csrf123", "hunter2", "user@example.com", "int main")) {
            assertThat(redacted).doesNotContain(forbidden)
        }
    }
}
