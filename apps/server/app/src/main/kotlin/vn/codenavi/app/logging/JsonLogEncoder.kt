package vn.codenavi.app.logging

import ch.qos.logback.classic.spi.ILoggingEvent
import ch.qos.logback.classic.spi.IThrowableProxy
import ch.qos.logback.core.encoder.EncoderBase
import java.nio.charset.StandardCharsets
import java.time.Instant

/**
 * C27: structured one-line JSON log encoder carrying MDC `requestId` and `traceparent`
 * plus redacted message/exception metadata (exception class names only, never raw SQL binds
 * or learner payloads).
 */
class JsonLogEncoder : EncoderBase<ILoggingEvent>() {
    override fun headerBytes(): ByteArray = ByteArray(0)

    override fun footerBytes(): ByteArray = ByteArray(0)

    override fun encode(event: ILoggingEvent): ByteArray {
        val fields = linkedMapOf<String, Any?>(
            "timestamp" to Instant.ofEpochMilli(event.timeStamp).toString(),
            "level" to event.level.toString(),
            "logger" to event.loggerName,
            "thread" to event.threadName,
            "message" to LogRedactor.redact(event.formattedMessage),
            "requestId" to event.mdcPropertyMap["requestId"],
            "traceparent" to event.mdcPropertyMap["traceparent"],
        )
        val exception = event.throwableProxy
        if (exception != null) {
            fields["exception"] = exceptionClassChain(exception)
        }
        return (toJson(fields) + "\n").toByteArray(StandardCharsets.UTF_8)
    }

    private fun exceptionClassChain(proxy: IThrowableProxy): String {
        val chain = mutableListOf<String>()
        var current: IThrowableProxy? = proxy
        while (current != null && chain.size < MAX_EXCEPTION_DEPTH) {
            chain.add(current.className ?: "Throwable")
            current = current.cause
        }
        return chain.joinToString(" <- ")
    }

    private fun toJson(fields: Map<String, Any?>): String = buildString {
        append('{')
        var first = true
        for ((key, value) in fields) {
            if (!first) append(',')
            first = false
            appendJsonString(key)
            append(':')
            when (value) {
                null -> append("null")
                is Number -> append(value)
                is Boolean -> append(value)
                else -> appendJsonString(value.toString())
            }
        }
        append('}')
    }

    private fun StringBuilder.appendJsonString(value: String) {
        append('"')
        for (ch in value) {
            when (ch) {
                '"' -> append("\\\"")
                '\\' -> append("\\\\")
                '\n' -> append("\\n")
                '\r' -> append("\\r")
                '\t' -> append("\\t")
                else -> if (ch.code < 0x20) append("\\u%04x".format(ch.code)) else append(ch)
            }
        }
        append('"')
    }

    companion object {
        private const val MAX_EXCEPTION_DEPTH = 8
    }
}
