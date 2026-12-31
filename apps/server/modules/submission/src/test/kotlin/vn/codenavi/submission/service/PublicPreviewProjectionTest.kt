package vn.codenavi.submission.service

import com.fasterxml.jackson.databind.ObjectMapper
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test

/**
 * A15 regression: the history detail DTO passes through only a bounded JSON object of the pillar
 * previews the judge already sanitized; anything else (non-objects, oversized blobs) is dropped
 * instead of being streamed to a client.
 */
class PublicPreviewProjectionTest {

    private val mapper = ObjectMapper()

    @Test
    fun `object previews pass through unchanged`() {
        val preview = mapOf(
            "columns" to listOf(mapOf("name" to "id")),
            "rows" to listOf(listOf(mapOf("value" to "1"))),
            "truncated" to false,
        )
        assertThat(PublicPreviewProjection.bounded(mapper, preview)).isEqualTo(preview)
    }

    @Test
    fun `non-object previews are dropped`() {
        assertThat(PublicPreviewProjection.bounded(mapper, listOf(1, 2, 3))).isNull()
        assertThat(PublicPreviewProjection.bounded(mapper, "AC")).isNull()
        assertThat(PublicPreviewProjection.bounded(mapper, 42)).isNull()
        assertThat(PublicPreviewProjection.bounded(mapper, null)).isNull()
    }

    @Test
    fun `oversized previews are dropped instead of bloating the detail DTO`() {
        val huge = mapOf("summary" to mapOf("blob" to "x".repeat(PublicPreviewProjection.MAX_PREVIEW_BYTES + 1)))
        assertThat(PublicPreviewProjection.bounded(mapper, huge)).isNull()
    }
}
