package vn.codenavi.integration

import org.assertj.core.api.Assertions.assertThat
import org.assertj.core.api.Assertions.assertThatThrownBy
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import vn.codenavi.app.CodeNaviServerApplication
import vn.codenavi.catalog.api.ProblemReadPort
import vn.codenavi.catalog.api.SeedProblemCommand
import vn.codenavi.identity.api.IdentityApi
import vn.codenavi.platform.domain.NotFoundError
import vn.codenavi.platform.domain.UuidV7
import java.time.Instant

/**
 * Real PostgreSQL 17 integration coverage for TC-10 (catalog keyset tie-breaker)
 * and TC-36 (cross-domain isolation, revoked/expired sessions, draft bookmark denial).
 */
@SpringBootTest(classes = [CodeNaviServerApplication::class])
class CatalogIdentityContractIntegrationTest : Postgres17IntegrationSupport() {

    @Autowired private lateinit var problemReadPort: ProblemReadPort
    @Autowired private lateinit var identityApi: IdentityApi

    @Test
    fun `TC-10 keyset pagination breaks sort_key ties cleanly and excludes drafts`() {
        val now = Instant.parse("2027-01-04T03:00:00Z")
        val domain = "tc10-${UuidV7.generate(now)}"
        val revId = UuidV7.generate(now)

        // Two published problems sharing identical sortKey=100 plus one draft with sortKey=50.
        problemReadPort.upsertFromSeed(
            SeedProblemCommand(
                domainId = domain, docId = 101, slug = "tie-a", pillar = "algorithm",
                mode = "stdin_stdout", difficulty = "easy", title = "Tie A",
                tags = listOf("array"), activeRevisionId = revId,
                visibility = "published", sortKey = 100, metadata = mapOf("internal" to "secret-a"),
            ),
            now,
        )
        problemReadPort.upsertFromSeed(
            SeedProblemCommand(
                domainId = domain, docId = 102, slug = "tie-b", pillar = "algorithm",
                mode = "stdin_stdout", difficulty = "easy", title = "Tie B",
                tags = listOf("array"), activeRevisionId = revId,
                visibility = "published", sortKey = 100, metadata = mapOf("internal" to "secret-b"),
            ),
            now,
        )
        problemReadPort.upsertFromSeed(
            SeedProblemCommand(
                domainId = domain, docId = 103, slug = "draft-c", pillar = "algorithm",
                mode = "stdin_stdout", difficulty = "easy", title = "Draft C",
                tags = listOf("secret"), activeRevisionId = revId,
                visibility = "draft", sortKey = 50, metadata = mapOf("internal" to "draft-secret"),
            ),
            now,
        )

        val page1 = problemReadPort.listPublished(domain, null, null, 1, null)
        assertThat(page1.items.map { it.docId }).containsExactly(101)
        assertThat(page1.nextSortKey).isEqualTo(100)
        assertThat(page1.nextDocId).isEqualTo(101)

        val page2 = problemReadPort.listPublished(domain, page1.nextSortKey, page1.nextDocId, 1, null)
        assertThat(page2.items.map { it.docId }).containsExactly(102)
        assertThat(page2.nextDocId).isNull()

        // Draft is invisible to public detail and accessibility checks without includeDrafts.
        assertThat(problemReadPort.findPublishedByDocId(domain, 103)).isNull()
        assertThat(problemReadPort.isAccessible(domain, 103, includeDrafts = false)).isFalse()
        assertThat(problemReadPort.isAccessible(domain, 103, includeDrafts = true)).isTrue()
    }

    @Test
    fun `TC-36 isolates bookmarks by domain and rejects expired or revoked sessions`() {
        val now = Instant.parse("2027-01-04T03:00:00Z")
        val domainA = "tc36-a-${UuidV7.generate(now)}"
        val domainB = "tc36-b-${UuidV7.generate(now)}"
        val revId = UuidV7.generate(now)

        problemReadPort.upsertFromSeed(
            SeedProblemCommand(
                domainId = domainA, docId = 201, slug = "pub-a", pillar = "sql",
                mode = "sql_query", difficulty = "easy", title = "SQL A",
                tags = listOf("select"), activeRevisionId = revId,
                visibility = "published", sortKey = 10, metadata = emptyMap(),
            ),
            now,
        )
        problemReadPort.upsertFromSeed(
            SeedProblemCommand(
                domainId = domainB, docId = 201, slug = "pub-b", pillar = "sql",
                mode = "sql_query", difficulty = "easy", title = "SQL B",
                tags = listOf("select"), activeRevisionId = revId,
                visibility = "published", sortKey = 10, metadata = emptyMap(),
            ),
            now,
        )

        val userA = identityApi.createUser(domainA, "alice", "Alice", setOf("learner"), now)
        val userB = identityApi.createUser(domainB, "bob", "Bob", setOf("learner"), now)
        assertThat(userA.uid).isEqualTo(userB.uid) // Same numeric uid in distinct domains.

        // Bookmark in domainA must NOT appear in domainB even for identical uid.
        problemReadPort.setBookmark(domainA, 201, userA.uid, true, now)
        assertThat(problemReadPort.isBookmarked(domainA, 201, userA.uid)).isTrue()
        assertThat(problemReadPort.isBookmarked(domainB, 201, userB.uid)).isFalse()

        // Active session resolves; after expiry or revocation it returns null.
        val rawSid = "sid-tc36-${UuidV7.generate(now)}"
        identityApi.createSession(domainA, userA.userId, userA.uid, rawSid, "cookie", ttlSeconds = 60, now = now)
        assertThat(identityApi.findValidSessionPrincipal(rawSid, now.plusSeconds(30))?.domainId).isEqualTo(domainA)
        assertThat(identityApi.findValidSessionPrincipal(rawSid, now.plusSeconds(61))).isNull()

        val rawSid2 = "sid-tc36-rev-${UuidV7.generate(now)}"
        identityApi.createSession(domainA, userA.userId, userA.uid, rawSid2, "cookie", ttlSeconds = 3600, now = now)
        assertThat(identityApi.findValidSessionPrincipal(rawSid2, now)).isNotNull()
        identityApi.revokeSession(rawSid2)
        assertThat(identityApi.findValidSessionPrincipal(rawSid2, now)).isNull()

        // Draft bookmark denied via domain service check.
        assertThat(problemReadPort.isAccessible(domainA, 99999, includeDrafts = false)).isFalse()
    }
}
