package vn.codenavi.app.logging

/**
 * C27: redacts credentials, session cookies, passwords, emails and learner source from log text.
 * Applied to every structured log line emitted by [JsonLogEncoder].
 */
object LogRedactor {
    private val FENCED_CODE = Regex("(?s)```.*?```")
    private val JWT = Regex("\\beyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\b")
    private val BEARER = Regex("(?i)\\bBearer\\s+[A-Za-z0-9._~+/=-]+")
    private val COOKIE_HEADER = Regex("(?i)\\b(Cookie|Set-Cookie)\\s*[:=]\\s*[^\\r\\n]+")
    private val SESSION_COOKIE = Regex("(?i)\\b(codenavi_sid|codenavi_csrf|sessionid|session|connect\\.sid)=([^;\\s,]+)")
    private val JSON_SECRET = Regex(
        "(?i)\"(password|currentPassword|newPassword|passwd|secret|token|workerToken|worker_token|authorization|cookie|sessionToken)\"\\s*:\\s*\"(?:\\\\.|[^\"\\\\])*\"",
    )
    private val KV_SECRET = Regex(
        "(?i)\\b(password|currentPassword|newPassword|passwd|secret|token|workerToken|worker_token|apiKey|api_key)\\s*[=:]\\s*([^\\s,;&]+)",
    )
    private val EMAIL = Regex("\\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}\\b")
    private val JSON_SOURCE = Regex(
        "(?i)\"(sourceCode|source_code|learnerSource|learner_source|source|code|solution|answer)\"\\s*:\\s*\"(?:\\\\.|[^\"\\\\])*\"",
    )
    private val KV_SOURCE = Regex(
        "(?im)\\b(sourceCode|source_code|learnerSource|learner_source|source|code|solution|answer)\\s*[=:]\\s*.*$",
    )

    fun redact(input: String?): String {
        if (input.isNullOrEmpty()) return ""
        var value = FENCED_CODE.replace(input, "[REDACTED_CODE]")
        value = JWT.replace(value, "[REDACTED_JWT]")
        value = BEARER.replace(value, "Bearer [REDACTED]")
        value = COOKIE_HEADER.replace(value) { match ->
            val name = match.groupValues[1]
            "$name: [REDACTED]"
        }
        value = SESSION_COOKIE.replace(value) { match -> "${match.groupValues[1]}=[REDACTED]" }
        value = JSON_SECRET.replace(value) { match -> "\"${match.groupValues[1]}\":\"[REDACTED]\"" }
        value = KV_SECRET.replace(value) { match -> "${match.groupValues[1]}=[REDACTED]" }
        value = EMAIL.replace(value, "[REDACTED_EMAIL]")
        value = JSON_SOURCE.replace(value) { match -> "\"${match.groupValues[1]}\":\"[REDACTED]\"" }
        value = KV_SOURCE.replace(value) { match -> "${match.groupValues[1]}=[REDACTED]" }
        return value
    }
}
