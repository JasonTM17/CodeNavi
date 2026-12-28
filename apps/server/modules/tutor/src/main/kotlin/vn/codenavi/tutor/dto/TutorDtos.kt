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
)
