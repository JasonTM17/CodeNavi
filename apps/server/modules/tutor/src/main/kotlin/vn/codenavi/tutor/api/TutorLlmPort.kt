package vn.codenavi.tutor.api

/**
 * Outbound LLM gateway port for Socratic Tutor generation (owner sign-off 6=A+DeepSeek).
 * Implementations must strictly disable tool calling (`tools: []`) and streaming (`stream: false`),
 * enforce request timeouts and circuit breaking, and never log or expose provider API keys.
 */
data class TutorLlmRequest(
    val systemPrompt: String,
    val userPrompt: String,
    val maxTokens: Int,
    val temperature: Double,
    val requestId: String,
)

data class TutorLlmResult(
    val ok: Boolean,
    val content: String?,
    val inputTokens: Int,
    val outputTokens: Int,
    val providerCode: String,
    val failureReason: String? = null,
)

interface TutorLlmClient {
    fun isConfigured(): Boolean
    fun complete(request: TutorLlmRequest): TutorLlmResult
}

/** Fail-closed kill-switch check (backed by `tutor.runtime_flags` with TTL <= 15s). */
fun interface TutorKillSwitchPort {
    fun isEnabled(): Boolean
}
