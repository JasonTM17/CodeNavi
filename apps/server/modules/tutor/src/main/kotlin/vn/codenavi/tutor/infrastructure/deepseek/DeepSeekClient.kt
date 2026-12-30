package vn.codenavi.tutor.infrastructure.deepseek

import com.fasterxml.jackson.databind.ObjectMapper
import vn.codenavi.tutor.api.TutorLlmClient
import vn.codenavi.tutor.api.TutorLlmRequest
import vn.codenavi.tutor.api.TutorLlmResult
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.net.http.HttpTimeoutException
import java.time.Clock
import java.time.Duration
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

/**
 * OpenAI-compatible DeepSeek HTTPS client with strict hardening:
 * - Always sends `tools: []` and `stream: false`.
 * - Enforces request timeout and consecutive-failure circuit breaker.
 * - Never throws raw provider errors or leaks `DEEPSEEK_API_KEY`.
 */
class DeepSeekClient(
    private val properties: DeepSeekProperties,
    private val objectMapper: ObjectMapper = ObjectMapper(),
    private val clock: Clock = Clock.systemUTC(),
    private val httpClient: HttpClient = HttpClient.newBuilder()
        .connectTimeout(Duration.ofMillis(properties.timeoutMs.coerceIn(1_000L, 30_000L)))
        .build(),
) : TutorLlmClient {
    private val consecutiveFailures = AtomicInteger(0)
    private val circuitOpenUntilMs = AtomicLong(0L)

    override fun isConfigured(): Boolean = properties.enabled && properties.hasApiKey()

    /** Builds canonical JSON body; exposed internally for unit contract verification. */
    internal fun buildRequestBodyJson(request: TutorLlmRequest): String {
        val payload = linkedMapOf<String, Any>(
            "model" to properties.model,
            "stream" to false,
            "tools" to emptyList<Any>(),
            "max_tokens" to request.maxTokens.coerceIn(1, properties.maxTokens.coerceAtLeast(1)),
            "temperature" to request.temperature.coerceIn(0.0, 1.0),
            "messages" to listOf(
                mapOf("role" to "system", "content" to request.systemPrompt),
                mapOf("role" to "user", "content" to request.userPrompt),
            ),
        )
        return objectMapper.writeValueAsString(payload)
    }

    override fun complete(request: TutorLlmRequest): TutorLlmResult {
        if (!isConfigured()) {
            return TutorLlmResult(false, null, 0, 0, "DISABLED", "deepseek-disabled-or-missing-key")
        }
        val nowMs = clock.millis()
        if (nowMs < circuitOpenUntilMs.get()) {
            return TutorLlmResult(false, null, 0, 0, "CIRCUIT_OPEN", "circuit-breaker-open")
        }

        val endpoint = properties.baseUrl.trimEnd('/') + "/v1/chat/completions"
        val httpRequest = HttpRequest.newBuilder(URI.create(endpoint))
            .timeout(Duration.ofMillis(properties.timeoutMs.coerceIn(1_000L, 30_000L)))
            .header("Content-Type", "application/json")
            .header("Authorization", "Bearer ${properties.apiKey}")
            .header("X-Request-Id", request.requestId)
            .POST(HttpRequest.BodyPublishers.ofString(buildRequestBodyJson(request)))
            .build()

        return try {
            val response = httpClient.send(httpRequest, HttpResponse.BodyHandlers.ofString())
            val status = response.statusCode()
            when {
                status in 200..299 -> {
                    consecutiveFailures.set(0)
                    circuitOpenUntilMs.set(0L)
                    parseSuccessBody(response.body())
                }
                status == 429 -> {
                    recordFailure(nowMs)
                    TutorLlmResult(false, null, 0, 0, "HTTP_429", "provider-rate-limited")
                }
                status >= 500 -> {
                    recordFailure(nowMs)
                    TutorLlmResult(false, null, 0, 0, "HTTP_5XX", "provider-server-error-$status")
                }
                else -> {
                    TutorLlmResult(false, null, 0, 0, "HTTP_$status", "provider-rejected-$status")
                }
            }
        } catch (_: HttpTimeoutException) {
            recordFailure(nowMs)
            TutorLlmResult(false, null, 0, 0, "TIMEOUT", "provider-timeout")
        } catch (_: Exception) {
            recordFailure(nowMs)
            TutorLlmResult(false, null, 0, 0, "NETWORK_ERROR", "provider-transport-error")
        }
    }

    private fun parseSuccessBody(body: String): TutorLlmResult {
        val node = objectMapper.readTree(body)
        val content = node.path("choices").path(0).path("message").path("content").asText("")
        val usage = node.path("usage")
        val inputTokens = usage.path("prompt_tokens").asInt(0).coerceAtLeast(0)
        val outputTokens = usage.path("completion_tokens").asInt(0).coerceAtLeast(0)
        return TutorLlmResult(
            ok = content.isNotBlank(),
            content = content.takeIf { it.isNotBlank() },
            inputTokens = inputTokens,
            outputTokens = outputTokens,
            providerCode = "DEEPSEEK_OK",
            failureReason = if (content.isBlank()) "empty-content" else null,
        )
    }

    private fun recordFailure(nowMs: Long) {
        val failures = consecutiveFailures.incrementAndGet()
        if (failures >= properties.circuitFailureThreshold.coerceAtLeast(1)) {
            circuitOpenUntilMs.set(nowMs + properties.circuitOpenMs.coerceAtLeast(1_000L))
            consecutiveFailures.set(0)
        }
    }
}
