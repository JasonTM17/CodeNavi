package vn.codenavi.integration

import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.test.context.DynamicPropertyRegistry
import org.springframework.test.context.DynamicPropertySource
import vn.codenavi.app.CodeNaviServerApplication
import vn.codenavi.app.seed.ContentSeedService
import vn.codenavi.app.seed.ContentSeedSummary
import vn.codenavi.platform.domain.UuidV7
import java.nio.file.Path
import java.time.Instant
import java.util.UUID
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.CyclicBarrier
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * LBUG-04 regression: two instances booting against the same database used to race inside
 * `ContentSeedService.seedFromRepo` (neither could see the other's uncommitted revisions), so a
 * fleet duplicated `authoring.revisions` or failed the publication insert. The startup seed now
 * holds the project's transaction-scoped advisory lock (`content:seed:<domain>`), which serializes
 * the writers and lets the loser only re-verify the committed content.
 */
@SpringBootTest(classes = [CodeNaviServerApplication::class])
class ContentSeedStartupLockIntegrationTest : Postgres17IntegrationSupport() {

    @Autowired private lateinit var contentSeedService: ContentSeedService
    @Autowired private lateinit var jdbc: JdbcClient

    companion object {
        /**
         * Production leaves `lock_timeout` unset, so a second instance waits for the advisory
         * lock. The shared test container sets 2s so lock waits surface elsewhere; a slow first
         * seed must not turn this concurrency case into a lock-timeout flake.
         */
        @JvmStatic
        @DynamicPropertySource
        fun seedWaitProperties(registry: DynamicPropertyRegistry) {
            registry.add("spring.datasource.hikari.connection-init-sql") { "SET lock_timeout = 0" }
        }
    }

    @Test
    fun `concurrent startup seeds serialize and never duplicate revisions`() {
        val repoRoot = Path.of(System.getProperty("codenavi.repo.root"))
        val domain = "seed-race-${UuidV7.generate()}"
        // Unique run SHAs: the Testcontainers database is shared with other seed tests.
        val shas = listOf(UUID.randomUUID(), UUID.randomUUID())
            .map { it.toString().replace("-", "") + "0".repeat(8) }
        val now = Instant.parse("2027-01-04T03:00:00Z")
        val barrier = CyclicBarrier(2)
        val summaries = ConcurrentLinkedQueue<ContentSeedSummary>()
        val errors = ConcurrentLinkedQueue<Throwable>()
        val executor = Executors.newFixedThreadPool(2)
        try {
            repeat(2) { instance ->
                executor.execute {
                    try {
                        barrier.await(10, TimeUnit.SECONDS)
                        summaries += contentSeedService.seedFromRepo(
                            repoRoot,
                            domainId = domain,
                            gitSha = shas[instance],
                            now = now,
                        )
                    } catch (ex: Throwable) {
                        errors += ex
                    }
                }
            }
            executor.shutdown()
            assertThat(executor.awaitTermination(120, TimeUnit.SECONDS)).isTrue
        } finally {
            executor.shutdownNow()
        }

        assertThat(errors.map { "${it.javaClass.simpleName}: ${it.message}" })
            .`as`("both instances must complete a concurrent seed")
            .isEmpty()
        assertThat(summaries.map { it.problemsSeeded }).containsExactly(99, 99)

        val revisions = jdbc.sql(
            "SELECT COUNT(*) FROM authoring.revisions WHERE domain_id = :domain",
        ).param("domain", domain).query(Int::class.java).single()
        assertThat(revisions).`as`("one revision per seeded problem, never a duplicate race write").isEqualTo(99)

        val problems = jdbc.sql(
            "SELECT COUNT(*) FROM catalog.problems WHERE domain_id = :domain",
        ).param("domain", domain).query(Int::class.java).single()
        assertThat(problems).isEqualTo(99)

        val runs = jdbc.sql(
            "SELECT COUNT(*) FROM platform.content_seed_runs WHERE git_sha IN (:first, :second)",
        )
            .param("first", shas[0])
            .param("second", shas[1])
            .query(Int::class.java)
            .single()
        assertThat(runs).`as`("each instance recorded its idempotent seed run").isEqualTo(2)
    }
}
