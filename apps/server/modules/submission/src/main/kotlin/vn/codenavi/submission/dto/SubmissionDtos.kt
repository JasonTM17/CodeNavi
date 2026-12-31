package vn.codenavi.submission.dto

import com.fasterxml.jackson.annotation.JsonAnySetter
import com.fasterxml.jackson.annotation.JsonIgnore
import com.fasterxml.jackson.annotation.JsonInclude
import com.fasterxml.jackson.databind.JsonNode
import java.math.BigDecimal
import java.time.Instant
import java.util.UUID

/**
 * HTTP request DTO for POST /submissions and POST /submissions/runs.
 *
 * Properties are mutable so Jackson can also report unknown JSON fields explicitly
 * instead of silently dropping them. Server-resolved fields (pillar, mode) are
 * never trusted from this body.
 */
class SubmissionRequestDto {
    var problemId: Int? = null
    var revisionId: String? = null
    var mode: String? = null
    var runtimeId: String? = null
    var source: String? = null
    var idempotencyKey: String? = null

    private var inputValue: JsonNode? = null

    @get:JsonIgnore
    var inputPresent: Boolean = false
        private set

    var input: JsonNode?
        get() = inputValue
        set(value) {
            inputValue = value
            inputPresent = true
        }

    @get:JsonIgnore
    val unexpectedFields: MutableSet<String> = linkedSetOf()

    @JsonAnySetter
    fun captureUnexpectedField(name: String, _value: Any?) {
        unexpectedFields.add(name)
    }
}

/**
 * HTTP request DTO for the staff rejudge endpoint.
 *
 * A single-record request only carries an optional canonical `revisionId`.
 * A batch request is anchored on an existing record's problem and carries
 * `problemId`, `targetRevisionId` (or `revisionId`) and a human `reason`.
 */
class RejudgeRequestDto {
    private var revisionValue: JsonNode? = null

    @get:JsonIgnore
    var revisionIdPresent: Boolean = false
        private set

    var revisionId: JsonNode?
        get() = revisionValue
        set(value) {
            revisionValue = value
            revisionIdPresent = true
        }

    private var targetRevisionValue: JsonNode? = null

    @get:JsonIgnore
    var targetRevisionIdPresent: Boolean = false
        private set

    var targetRevisionId: JsonNode?
        get() = targetRevisionValue
        set(value) {
            targetRevisionValue = value
            targetRevisionIdPresent = true
        }

    var problemId: Int? = null
    var reason: String? = null

    @get:JsonIgnore
    val unexpectedFields: MutableSet<String> = linkedSetOf()

    @JsonAnySetter
    fun captureUnexpectedField(name: String, _value: Any?) {
        unexpectedFields.add(name)
    }
}

data class SubmissionAcceptedResponse(
    val recordId: UUID,
    val problemId: Int,
    val revisionId: UUID,
    val purpose: String,
    val runKind: String? = null,
    val pillar: String,
    val mode: String,
    val runtimeId: String,
    val lifecycle: String,
    val verdict: String? = null,
    val score: BigDecimal? = null,
    val stars: Int? = null,
    val generation: Int,
    val sequence: Int = 1,
    val replayed: Boolean,
    val createdAt: Instant,
    /** A13: present only when the record was admitted through the contest entry endpoint. */
    @get:JsonInclude(JsonInclude.Include.NON_NULL)
    val contestId: UUID? = null,
)

data class SubmissionCancelResponse(
    val recordId: UUID,
    val problemId: Int,
    val lifecycle: String,
    val generation: Int,
    val sequence: Int = 1,
    val cancelled: Boolean,
)

data class RejudgeResponseDto(
    val recordId: UUID? = null,
    val batchId: UUID? = null,
    val problemId: Int,
    val targetRevisionId: UUID? = null,
    val lifecycle: String? = null,
    val generation: Int? = null,
    val status: String,
)
