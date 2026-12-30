package vn.codenavi.integration

import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.beans.factory.annotation.Qualifier
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.test.web.server.LocalServerPort
import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping
import vn.codenavi.app.CodeNaviServerApplication
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse

/**
 * Phase 6 Step 6.3 (`OVL2-05`) sunset oracle: the `10` deprecated API v1 aliases are gone.
 *
 * Replaces the old "10 aliases emit Deprecation + successor Link" contract with a strictly
 * stronger one: the legacy templates must not be mapped at all, every concrete legacy URL must
 * answer `404` with no `Deprecation` and no `Link: <canonical>; rel="successor-version"` header,
 * and every canonical successor must still be routed with the same auth/visibility surface.
 */
@SpringBootTest(
    classes = [CodeNaviServerApplication::class],
    webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
)
class LegacyAliasSunsetIntegrationTest : Postgres17IntegrationSupport() {

    @LocalServerPort
    private var port: Int = 0

    @Autowired
    @Qualifier("requestMappingHandlerMapping")
    private lateinit var handlerMapping: RequestMappingHandlerMapping

    /** One retired alias: HTTP verb, legacy template, concrete legacy URL and canonical successor. */
    private data class RetiredAlias(
        val method: String,
        val legacyTemplate: String,
        val legacyUrl: String,
        val canonicalTemplate: String,
        val canonicalUrl: String,
        /**
         * Expected canonical status, or `null` when the canonical answer depends on seeded content
         * (problem detail / immutable revision). Those two are proven by the handler-mapping test.
         */
        val canonicalStatus: Int?,
    )

    @Test
    fun `all 10 retired API v1 aliases answer 404 without Deprecation or successor Link headers`() {
        val client = HttpClient.newHttpClient()
        for (alias in RETIRED_ALIASES) {
            val legacy = send(client, alias.method, alias.legacyUrl)
            assertThat(legacy.statusCode())
                .describedAs("%s %s must be gone after Step 6.3", alias.method, alias.legacyUrl)
                .isEqualTo(404)
            assertThat(legacy.headers().firstValue("Deprecation"))
                .describedAs("no Deprecation header on retired %s", alias.legacyUrl).isEmpty
            assertThat(legacy.headers().firstValue("Link"))
                .describedAs("no successor Link on retired %s", alias.legacyUrl).isEmpty
            assertThat(legacy.headers().firstValue("Sunset"))
                .describedAs("no Sunset header on retired %s", alias.legacyUrl).isEmpty

            val canonical = send(client, alias.method, alias.canonicalUrl)
            if (alias.canonicalStatus != null) {
                assertThat(canonical.statusCode())
                    .describedAs("canonical %s %s must stay routed", alias.method, alias.canonicalUrl)
                    .isEqualTo(alias.canonicalStatus)
            }
            assertThat(canonical.headers().firstValue("Deprecation"))
                .describedAs("canonical %s must never carry Deprecation", alias.canonicalUrl).isEmpty
            assertThat(canonical.headers().firstValue("Link"))
                .describedAs("canonical %s must never carry a successor Link", alias.canonicalUrl).isEmpty
        }
    }

    @Test
    fun `no handler mapping survives for a retired alias template while every canonical successor is mapped`() {
        val mappedTemplates = handlerMapping.handlerMethods.keys.flatMap { it.patternValues }.toSet()
        for (alias in RETIRED_ALIASES) {
            assertThat(mappedTemplates)
                .describedAs("legacy template %s must not be declared by any controller", alias.legacyTemplate)
                .doesNotContain(alias.legacyTemplate)
            assertThat(mappedTemplates)
                .describedAs("canonical template %s must stay declared", alias.canonicalTemplate)
                .contains(alias.canonicalTemplate)
        }
    }

    private fun send(client: HttpClient, method: String, path: String): HttpResponse<String> =
        client.send(
            HttpRequest.newBuilder(URI.create("http://localhost:$port$path"))
                .method(method, HttpRequest.BodyPublishers.noBody())
                .build(),
            HttpResponse.BodyHandlers.ofString(),
        )

    private companion object {
        private const val REVISION_ID = "0e1f2a3b-4c5d-4e6f-8a9b-0c1d2e3f4a5b"

        val RETIRED_ALIASES: List<RetiredAlias> = listOf(
            RetiredAlias(
                "GET",
                "/codenavi/api/v1/admin/audit",
                "/codenavi/api/v1/admin/audit",
                "/codenavi/api/v1/admin/audit/logs",
                "/codenavi/api/v1/admin/audit/logs",
                401,
            ),
            RetiredAlias(
                "GET",
                "/codenavi/api/v1/problems",
                "/codenavi/api/v1/problems",
                "/codenavi/api/v1/catalog/problems",
                "/codenavi/api/v1/catalog/problems",
                200,
            ),
            RetiredAlias(
                "GET",
                "/codenavi/api/v1/problems/{problemId}",
                "/codenavi/api/v1/problems/1",
                "/codenavi/api/v1/catalog/problems/{problemId}",
                "/codenavi/api/v1/catalog/problems/1",
                null,
            ),
            RetiredAlias(
                "GET",
                "/codenavi/api/v1/problems/{problemId}/revisions/{revisionId}",
                "/codenavi/api/v1/problems/1/revisions/$REVISION_ID",
                "/codenavi/api/v1/catalog/problems/{problemId}/revisions/{revisionId}",
                "/codenavi/api/v1/catalog/problems/1/revisions/$REVISION_ID",
                null,
            ),
            RetiredAlias(
                "POST",
                "/codenavi/api/v1/problems/{problemId}/bookmark",
                "/codenavi/api/v1/problems/1/bookmark",
                "/codenavi/api/v1/catalog/problems/{problemId}/bookmark",
                "/codenavi/api/v1/catalog/problems/1/bookmark",
                400,
            ),
            RetiredAlias(
                "GET",
                "/codenavi/api/v1/session",
                "/codenavi/api/v1/session",
                "/codenavi/api/v1/auth/session",
                "/codenavi/api/v1/auth/session",
                200,
            ),
            RetiredAlias(
                "GET",
                "/codenavi/api/v1/capabilities",
                "/codenavi/api/v1/capabilities",
                "/codenavi/api/v1/judging/capabilities",
                "/codenavi/api/v1/judging/capabilities",
                200,
            ),
            RetiredAlias(
                "GET",
                "/codenavi/api/v1/admin/operations",
                "/codenavi/api/v1/admin/operations",
                "/codenavi/api/v1/admin/judging/operations",
                "/codenavi/api/v1/admin/judging/operations",
                401,
            ),
            RetiredAlias(
                "GET",
                "/codenavi/api/v1/leaderboard/practice",
                "/codenavi/api/v1/leaderboard/practice",
                "/codenavi/api/v1/leaderboard",
                "/codenavi/api/v1/leaderboard",
                200,
            ),
            RetiredAlias(
                "POST",
                "/codenavi/api/v1/runs",
                "/codenavi/api/v1/runs",
                "/codenavi/api/v1/submissions/runs",
                "/codenavi/api/v1/submissions/runs",
                401,
            ),
        )
    }
}
