package vn.codenavi.tutor.infrastructure.deepseek

import java.math.BigDecimal

/**
 * External DeepSeek LLM configuration (owner sign-off 6=A+DeepSeek).
 * Defaults to fail-closed (`enabled = false`) and masks `apiKey` in `toString()`.
 */
data class DeepSeekProperties(
    val enabled: Boolean = false,
    val baseUrl: String = "https://api.deepseek.com",
    val apiKey: String = "",
    val model: String = "deepseek-chat",
    val timeoutMs: Long = 12_000L,
    val maxTokens: Int = 512,
    val killSwitchCacheTtlMs: Long = 15_000L,
    val circuitFailureThreshold: Int = 3,
    val circuitOpenMs: Long = 30_000L,
    val dailyCapUsd: BigDecimal = BigDecimal("5.00"),
    val estimatedMaxRequestUsd: BigDecimal = BigDecimal("0.02"),
) {
    fun hasApiKey(): Boolean = apiKey.isNotBlank()

    override fun toString(): String =
        "DeepSeekProperties(enabled=$enabled, baseUrl='$baseUrl', apiKey='${if (hasApiKey()) "***REDACTED***" else ""}', " +
            "model='$model', timeoutMs=$timeoutMs, maxTokens=$maxTokens, killSwitchCacheTtlMs=$killSwitchCacheTtlMs, " +
            "circuitFailureThreshold=$circuitFailureThreshold, circuitOpenMs=$circuitOpenMs, " +
            "dailyCapUsd=$dailyCapUsd, estimatedMaxRequestUsd=$estimatedMaxRequestUsd)"
}
