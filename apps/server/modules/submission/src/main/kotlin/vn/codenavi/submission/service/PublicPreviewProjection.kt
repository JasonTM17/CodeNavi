package vn.codenavi.submission.service

import com.fasterxml.jackson.core.type.TypeReference
import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper

/**
 * A15: bounded projection of the pillar previews that the judge already sanitized into
 * `submission.record_results.public_result` (`preview`, `systemDesignPreview`,
 * `designPatternPreview`).
 *
 * Pure so the bound/type rules are regression-tested without a database, and shared so the
 * history detail read and any future read path agree on what may reach a client.
 */
internal object PublicPreviewProjection {
    /** Hard cap for one pass-through preview object (judge-sanitized, but still untrusted input). */
    const val MAX_PREVIEW_BYTES = 65_536

    fun bounded(objectMapper: ObjectMapper, raw: Any?): Map<String, Any?>? {
        if (raw == null) return null
        val node: JsonNode = objectMapper.valueToTree(raw) ?: return null
        if (!node.isObject) return null
        if (objectMapper.writeValueAsBytes(node).size > MAX_PREVIEW_BYTES) return null
        return objectMapper.convertValue(node, object : TypeReference<Map<String, Any?>>() {})
    }
}
