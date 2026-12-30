package vn.codenavi.integration

import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.test.web.server.LocalServerPort
import org.springframework.http.HttpHeaders
import vn.codenavi.app.CodeNaviServerApplication
import vn.codenavi.app.seed.ContentSeedService
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.file.Path
import java.time.Instant

@SpringBootTest(
    classes = [CodeNaviServerApplication::class],
    webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
)
class CatalogHttpCachingIntegrationTest : Postgres17IntegrationSupport() {

    @LocalServerPort
    private var port: Int = 0

    @Autowired
    private lateinit var contentSeedService: ContentSeedService

    @Test
    fun `CatalogController returns ETag, Vary, Cache-Control, 304 on If-None-Match, and gzip for 1KB+ responses`() {
        val repoRoot = Path.of(System.getProperty("codenavi.repo.root"))
        contentSeedService.seedFromRepo(
            repoRoot,
            domainId = "default",
            gitSha = "3".repeat(40),
            now = Instant.parse("2027-01-04T03:00:00Z"),
        )

        val client = HttpClient.newHttpClient()
        val uri = URI.create("http://localhost:$port/codenavi/api/v1/catalog/problems?limit=50")

        val first = client.send(
            HttpRequest.newBuilder(uri)
                .header(HttpHeaders.ACCEPT_ENCODING, "gzip")
                .GET()
                .build(),
            HttpResponse.BodyHandlers.ofByteArray(),
        )
        assertThat(first.statusCode()).isEqualTo(200)
        val etag = first.headers().firstValue(HttpHeaders.ETAG).orElse("")
        assertThat(etag).startsWith("W/\"").endsWith("\"")
        assertThat(first.headers().firstValue(HttpHeaders.CONTENT_ENCODING)).contains("gzip")
        assertThat(first.headers().firstValue(HttpHeaders.CACHE_CONTROL))
            .contains("private, max-age=30, stale-while-revalidate=60")
        val vary = first.headers().firstValue(HttpHeaders.VARY).orElse("").lowercase()
        assertThat(vary).contains("cookie").contains("authorization").contains("accept-encoding")

        // Verify server.compression.enabled=true + min-response-size=1024 also compresses non-ETag JSON endpoints (/codenavi/api/v1/game/map).
        val gameMap = client.send(
            HttpRequest.newBuilder(URI.create("http://localhost:$port/codenavi/api/v1/game/map"))
                .header(HttpHeaders.ACCEPT_ENCODING, "gzip")
                .GET()
                .build(),
            HttpResponse.BodyHandlers.ofByteArray(),
        )
        assertThat(gameMap.statusCode()).isEqualTo(200)
        assertThat(gameMap.headers().firstValue(HttpHeaders.CONTENT_ENCODING)).contains("gzip")

        val notModified = client.send(
            HttpRequest.newBuilder(uri)
                .header(HttpHeaders.IF_NONE_MATCH, etag)
                .GET()
                .build(),
            HttpResponse.BodyHandlers.ofByteArray(),
        )
        assertThat(notModified.statusCode()).isEqualTo(304)

        // Verify web-compatible catalog list pagination (pageSize=100&page=1) and problemId/total fields.
        val webList = client.send(
            HttpRequest.newBuilder(URI.create("http://localhost:$port/codenavi/api/v1/catalog/problems?pageSize=100&page=1"))
                .GET()
                .build(),
            HttpResponse.BodyHandlers.ofString(),
        )
        assertThat(webList.statusCode()).isEqualTo(200)
        assertThat(webList.body()).contains("\"total\":99").contains("\"pageSize\":100").contains("\"problemId\":1")
        // Phase 6 Step 6.3 (OVL2-05): the retired legacy alias is gone (404, no RFC 8594/8288 headers),
        // while the canonical list path and the permanent health probes stay non-deprecated.
        val retiredAlias = client.send(
            HttpRequest.newBuilder(URI.create("http://localhost:$port/codenavi/api/v1/problems?pageSize=1"))
                .GET()
                .build(),
            HttpResponse.BodyHandlers.ofString(),
        )
        assertThat(retiredAlias.statusCode()).isEqualTo(404)
        assertThat(retiredAlias.headers().firstValue("Deprecation")).isEmpty()
        assertThat(retiredAlias.headers().firstValue("Link")).isEmpty()
        val canonical = client.send(
            HttpRequest.newBuilder(URI.create("http://localhost:$port/codenavi/api/v1/catalog/problems?pageSize=1"))
                .GET()
                .build(),
            HttpResponse.BodyHandlers.ofString(),
        )
        assertThat(canonical.statusCode()).isEqualTo(200)
        assertThat(canonical.headers().firstValue("Deprecation")).isEmpty()
        assertThat(canonical.headers().firstValue("Link")).isEmpty()
        val health = client.send(
            HttpRequest.newBuilder(URI.create("http://localhost:$port/healthz")).GET().build(),
            HttpResponse.BodyHandlers.ofString(),
        )
        assertThat(health.statusCode()).isEqualTo(200)
        assertThat(health.headers().firstValue("Deprecation")).isEmpty()

        // Verify all 4 pillar detail DTOs return rich public fields with zero private judge fields.
        val algo = client.send(HttpRequest.newBuilder(URI.create("http://localhost:$port/codenavi/api/v1/catalog/problems/1")).GET().build(), HttpResponse.BodyHandlers.ofString())
        assertThat(algo.statusCode()).isEqualTo(200)
        assertThat(algo.body())
            .contains("\"problemId\":1")
            .contains("\"revisionId\":")
            .contains("\"runtimes\":[")
            .contains("\"statement\":")
            .contains("\"starterCode\":")
            .doesNotContain("referenceSolutions")
            .doesNotContain("mutantSolutions")
            .doesNotContain("testcases")

        val sql = client.send(HttpRequest.newBuilder(URI.create("http://localhost:$port/codenavi/api/v1/catalog/problems/33")).GET().build(), HttpResponse.BodyHandlers.ofString())
        assertThat(sql.statusCode()).isEqualTo(200)
        assertThat(sql.body()).contains("\"sqlSchema\":")

        val sd = client.send(HttpRequest.newBuilder(URI.create("http://localhost:$port/codenavi/api/v1/catalog/problems/41")).GET().build(), HttpResponse.BodyHandlers.ofString())
        assertThat(sd.statusCode()).isEqualTo(200)
        assertThat(sd.body()).contains("\"systemDesign\":{").doesNotContain("hiddenWaves")

        val dp = client.send(HttpRequest.newBuilder(URI.create("http://localhost:$port/codenavi/api/v1/catalog/problems/62")).GET().build(), HttpResponse.BodyHandlers.ofString())
        assertThat(dp.statusCode()).isEqualTo(200)
        assertThat(dp.body()).contains("\"designPattern\":{").doesNotContain("probeHarness")
    }
}
