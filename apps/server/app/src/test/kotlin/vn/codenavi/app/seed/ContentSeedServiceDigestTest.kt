package vn.codenavi.app.seed

import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test

/**
 * A23 regression: the seed digest used to hash only the manifest JSON, while `editorial.md` was
 * merged into the manifest afterwards. Editing the editorial therefore produced the same digest,
 * `findRevisionIdByDigest` matched the old revision, and the published problem kept stale prose.
 * The digest must now change with the editorial text and stay stable across CRLF/LF checkouts.
 */
class ContentSeedServiceDigestTest {

    private val manifest = """{"title":"Two Sum","difficulty":"easy"}"""

    @Test
    fun `a manifest without an editorial keeps the manifest-only digest`() {
        assertThat(ContentSeedService.contentDigest(manifest, null))
            .isEqualTo(vn.codenavi.platform.domain.CryptoDigest.sha256Hex(manifest))
    }

    @Test
    fun `changing the editorial text changes the digest`() {
        val first = ContentSeedService.contentDigest(manifest, "Explain the two-pointer idea.")
        val second = ContentSeedService.contentDigest(manifest, "Explain the hash-map idea.")
        assertThat(first).isNotEqualTo(second)
        assertThat(first).isNotEqualTo(vn.codenavi.platform.domain.CryptoDigest.sha256Hex(manifest))
    }

    @Test
    fun `CRLF and LF editorials hash identically`() {
        val lf = ContentSeedService.contentDigest(manifest, "# Note\nline two\n")
        val crlf = ContentSeedService.contentDigest(manifest, "# Note\r\nline two\r\n")
        assertThat(crlf).isEqualTo(lf)
    }

    @Test
    fun `the same manifest and editorial is stable`() {
        assertThat(ContentSeedService.contentDigest(manifest, "same"))
            .isEqualTo(ContentSeedService.contentDigest(manifest, "same"))
    }
}
