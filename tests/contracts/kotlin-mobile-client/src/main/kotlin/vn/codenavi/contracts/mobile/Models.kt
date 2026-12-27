// GENERATED FILE — DO NOT EDIT BY HAND.
// Regenerate: node tests/contracts/kotlin-mobile-client/generate-models.mjs
// Source: codenavi-v1 components.schemas via tests/contracts/build-codenavi-openapi.mjs
package vn.codenavi.contracts.mobile

import com.fasterxml.jackson.annotation.JsonIgnoreProperties

@JsonIgnoreProperties(ignoreUnknown = true)
data class SessionUser(
    val id: Int,
    val name: String,
)

@JsonIgnoreProperties(ignoreUnknown = true)
data class SessionPermissions(
    val author: Boolean,
    val publish: Boolean,
    val rejudge: Boolean,
)

@JsonIgnoreProperties(ignoreUnknown = true)
data class ErrorBody(
    val code: String,
    val requestId: String,
)

@JsonIgnoreProperties(ignoreUnknown = true)
data class ErrorRecovery(
    val action: String,
)

@JsonIgnoreProperties(ignoreUnknown = true)
data class BoundaryCodec(
    val createdAt: String,
    val label: String,
    val locale: String,
    val sampleValue: Double,
    val value: String,
    val verdict: String?,
)

@JsonIgnoreProperties(ignoreUnknown = true)
data class ErrorEnvelope(
    val error: ErrorBody,
    val recovery: ErrorRecovery? = null,
    val retryable: Boolean? = null,
)

@JsonIgnoreProperties(ignoreUnknown = true)
data class ProblemSummary(
    val bestStars: Int?,
    val bookmarked: Boolean,
    val difficulty: String,
    val mode: String,
    val problemId: Int,
    val reviewNote: String? = null,
    val revisionId: String,
    val runtimeId: String? = null,
    val title: String,
)

@JsonIgnoreProperties(ignoreUnknown = true)
data class SessionPayload(
    val csrfToken: String,
    val devLocal: Boolean? = null,
    val domainId: String,
    val permissions: SessionPermissions,
    val role: String? = null,
    val user: SessionUser?,
)
