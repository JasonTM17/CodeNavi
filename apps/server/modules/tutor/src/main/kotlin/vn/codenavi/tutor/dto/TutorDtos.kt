package vn.codenavi.tutor.dto

import com.fasterxml.jackson.annotation.JsonAnySetter
import com.fasterxml.jackson.annotation.JsonIgnore

/**
 * Tutor lexical search request. Only pillar, query, optional exactToken and bounded limit are
 * accepted; self-declared role, snapshot, source or ACL scope fields are rejected as UNEXPECTED_FIELD.
 */
class TutorSearchRequest(
    val pillar: String? = null,
    val query: String? = null,
    val exactToken: String? = null,
    val limit: Int? = null,
) {
    @get:JsonIgnore
    val unexpectedFields: MutableSet<String> = linkedSetOf()

    @JsonAnySetter
    fun captureUnexpectedField(name: String, value: Any?) {
        if (name.isNotBlank()) unexpectedFields.add(name)
    }
}

data class TutorChunkDto(
    val chunkId: String,
    val sourceId: String,
    val revisionId: String,
    val content: String,
)

data class TutorSearchResponse(
    val contractVersion: Int = 1,
    val pillar: String,
    val count: Int,
    val items: List<TutorChunkDto>,
)

data class TutorCapabilitiesResponse(
    val contractVersion: Int = 1,
    val retrieval: String = "lexical_vi",
    val pillars: List<String>,
    val maxLimit: Int,
    val requiresAuthentication: Boolean = true,
    val productionStaticHintsOnly: Boolean = true,
    val llmDispatchAllowed: Boolean = false,
)

/**
 * Policy evaluation request. Clients supply only target problemId and learning mode;
 * role, contestActive, publishState, consentState, and llmDispatchAllowed are strictly server-derived.
 */
class TutorPolicyEvaluateRequest(
    val problemId: Int? = null,
    val mode: String? = null,
) {
    @get:JsonIgnore
    val unexpectedFields: MutableSet<String> = linkedSetOf()

    @JsonAnySetter
    fun captureUnexpectedField(name: String, value: Any?) {
        if (name.isNotBlank()) unexpectedFields.add(name)
    }
}

data class TutorPolicyDecisionDto(
    val decision: String,
    val allowed: Boolean,
    val maxHintTier: Int,
    val reason: String,
    val missingDimensions: List<String>,
    val staticFallbackOnly: Boolean,
    val productionStaticHintsOnly: Boolean,
    val llmDispatchAllowed: Boolean,
    val policyVersion: String,
)

data class TutorPolicyEvaluateResponse(
    val contractVersion: Int = 1,
    val stage: String,
    val contentEmitted: Boolean,
    val modelCalls: Int,
    val hintBody: String?,
    val initial: TutorPolicyDecisionDto,
    val prePrompt: TutorPolicyDecisionDto?,
    val preReturn: TutorPolicyDecisionDto?,
    val dataHandling: Map<String, Map<String, Any>>,
)

class TutorConsentUpsertRequest(
    val problemId: Int? = null,
    val consentState: String? = null,
    val draftQuestion: String? = null,
    val codeSelectionOptIn: String? = null,
    val ttlDays: Int? = null,
) {
    @get:JsonIgnore
    val unexpectedFields: MutableSet<String> = linkedSetOf()

    @JsonAnySetter
    fun captureUnexpectedField(name: String, value: Any?) {
        if (name.isNotBlank()) unexpectedFields.add(name)
    }
}

data class TutorConsentResponse(
    val domainId: String,
    val problemId: Int,
    val consentState: String,
    val granted: Boolean = consentState == "granted",
    val policyVersion: String = vn.codenavi.tutor.domain.TutorContextPolicy.POLICY_VERSION,
    val updatedAt: String? = null,
    val erasureInProgress: Boolean = false,
    val hasDraftQuestion: Boolean,
    val hasCodeSelectionOptIn: Boolean,
)

class TutorPrivacyEraseRequest(
    val targetUid: Long? = null,
    val reason: String? = null,
) {
    @get:JsonIgnore
    val unexpectedFields: MutableSet<String> = linkedSetOf()

    @JsonAnySetter
    fun captureUnexpectedField(name: String, value: Any?) {
        if (name.isNotBlank()) unexpectedFields.add(name)
    }
}

data class TutorPrivacyEraseResponse(
    val runId: String,
    val domainId: String,
    val subjectHash: String,
    val erasedRowCount: Int,
    val tombstoneId: Long,
    val reason: String,
    val executedAt: String,
)

class TutorAskRequest(
    val problemId: Int? = null,
    val pillar: String? = null,
    val mode: String? = null,
    val question: String? = null,
    val hintTier: Int? = null,
    val codeSelection: String? = null,
) {
    @get:JsonIgnore
    val unexpectedFields: MutableSet<String> = linkedSetOf()

    @JsonAnySetter
    fun captureUnexpectedField(name: String, value: Any?) {
        if (name.isNotBlank()) unexpectedFields.add(name)
    }
}

data class TutorCitationDto(
    val chunkId: String,
    val sourceId: String,
    val revisionId: String,
    val quote: String,
)

data class TutorUsageDto(
    val inputTokens: Int,
    val outputTokens: Int,
    val providerCode: String,
)

data class TutorAskResponse(
    val contractVersion: Int = 1,
    val mode: String,
    val answer: String,
    val citations: List<TutorCitationDto>,
    val hintTier: Int,
    val policyReason: String,
    val modelCalls: Int,
    val usage: TutorUsageDto,
)
