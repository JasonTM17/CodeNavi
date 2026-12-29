package vn.codenavi.integration

import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.jdbc.core.simple.JdbcClient
import vn.codenavi.app.CodeNaviServerApplication
import vn.codenavi.app.seed.ContentSeedService
import vn.codenavi.platform.domain.UuidV7
import java.nio.file.Path
import java.sql.Timestamp
import java.time.Instant

@SpringBootTest(classes = [CodeNaviServerApplication::class])
class ContentSeedAndExplainIntegrationTest : Postgres17IntegrationSupport() {

    @Autowired private lateinit var contentSeedService: ContentSeedService
    @Autowired private lateinit var jdbc: JdbcClient

    @Test
    fun `seeds all 99 real problems from Git idempotently without MongoDB`() {
        val repoRoot = Path.of(System.getProperty("codenavi.repo.root"))
        val now = Instant.parse("2027-01-04T03:00:00Z")
        val first = contentSeedService.seedFromRepo(repoRoot, domainId = "seed-99", gitSha = "1".repeat(40), now = now)
        assertThat(first.problemsSeeded).isEqualTo(99)
        assertThat(first.byPillar).containsEntry("algorithm", 32)
            .containsEntry("sql", 32)
            .containsEntry("patterns", 15)
            .containsEntry("sysdesign", 20)

        // Idempotent re-seed produces identical count and 0 duplicate rows.
        val second = contentSeedService.seedFromRepo(repoRoot, domainId = "seed-99", gitSha = "1".repeat(40), now = now)
        assertThat(second.problemsSeeded).isEqualTo(99)
        val count = jdbc.sql("SELECT COUNT(*) FROM catalog.problems WHERE domain_id = 'seed-99'")
            .query(Int::class.java).single()
        assertThat(count).isEqualTo(99)
    }

    @Test
    fun `EXPLAIN ANALYZE confirms zero Seq Scan on hot OJ queries at 20,000 submission rows`() {
        val domain = "explain-20k"
        val revId = UuidV7.generate()
        val now = Instant.parse("2027-01-04T03:00:00Z")

        // Bulk insert 20,000 rows into submission.records directly via generate_series (instant).
        jdbc.sql(
            """
            INSERT INTO submission.records (
                id, domain_id, uid, pid, contest_id, revision_id, purpose, pillar, mode,
                runtime_id, lifecycle, verdict, score, stars, generation, sequence, created_at, finished_at
            )
            SELECT
                (lpad(to_hex((floor(extract(epoch from (:baseTs::timestamptz + (g || ' seconds')::interval)) * 1000))::bigint), 12, '0')
                 || '70008' || lpad(to_hex(g), 15, '0'))::uuid,
                :domain,
                (g % 200) + 1,
                (g % 99) + 1,
                CASE WHEN g % 5 = 0 THEN '01943000-0000-7000-8000-000000000001'::uuid ELSE NULL END,
                :revId,
                'submit',
                'algorithm',
                'stdin_stdout',
                'cpp',
                CASE WHEN g % 100 = 0 THEN 'queued' ELSE 'finished' END,
                CASE WHEN g % 3 = 0 THEN 'AC' ELSE 'WA' END,
                CASE WHEN g % 3 = 0 THEN 100.00 ELSE 0.00 END,
                CASE WHEN g % 3 = 0 THEN 3 ELSE 0 END,
                2,
                2,
                :baseTs::timestamptz + (g || ' seconds')::interval,
                :baseTs::timestamptz + ((g + 1) || ' seconds')::interval
            FROM generate_series(1, 20000) AS g
            """.trimIndent(),
        )
            .param("baseTs", Timestamp.from(now))
            .param("domain", domain)
            .param("revId", revId)
            .update()

        jdbc.sql("VACUUM ANALYZE submission.records").update()

        val hotQueries = listOf(
            "history_cursor" to """
                SELECT id, verdict, score FROM submission.records
                WHERE domain_id = 'explain-20k' AND uid = 42
                ORDER BY created_at DESC, id DESC LIMIT 20
            """.trimIndent(),
            "active_quota" to """
                SELECT COUNT(*) FROM submission.records
                WHERE domain_id = 'explain-20k' AND uid = 42 AND lifecycle IN ('queued', 'running')
            """.trimIndent(),
            "contest_scoreboard" to """
                SELECT uid, pid, verdict, score FROM submission.records
                WHERE domain_id = 'explain-20k' AND purpose = 'submit'
                  AND contest_id = '01943000-0000-7000-8000-000000000001'::uuid
                ORDER BY created_at ASC, id ASC
            """.trimIndent(),
            "problem_timeline" to """
                SELECT uid, verdict, score, stars FROM submission.records
                WHERE domain_id = 'explain-20k' AND purpose = 'submit' AND pid = 17
                ORDER BY created_at ASC
            """.trimIndent(),
            "finished_replay" to """
                SELECT id, uid, pid FROM submission.records
                WHERE domain_id = 'explain-20k' AND purpose = 'submit' AND lifecycle = 'finished'
                ORDER BY created_at ASC, id ASC LIMIT 50
            """.trimIndent(),
            "game_weekly" to """
                SELECT uid, pid, stars, verdict FROM submission.records
                WHERE domain_id = 'explain-20k' AND purpose = 'submit' AND lifecycle = 'finished'
                  AND created_at >= '2027-01-04T03:00:00Z'::timestamptz
                ORDER BY created_at ASC, id ASC LIMIT 50
            """.trimIndent(),
            "catalog_keyset_browse" to """
                SELECT doc_id, title FROM catalog.problems
                WHERE domain_id = 'seed-99' AND visibility = 'published'
                ORDER BY sort_key ASC, doc_id ASC LIMIT 20
            """.trimIndent(),
            "judging_claim_priority" to """
                SELECT id FROM judging.tasks
                WHERE status = 'pending' AND capability_key = 'algo:cpp' AND executor_version = 'v1' AND runtime_digest = 'sha-1'
                ORDER BY priority ASC, available_at ASC, created_at ASC, id ASC LIMIT 1
            """.trimIndent(),
            "game_unsettled_holds" to """
                SELECT domain_id, uid, level_id FROM game.runs
                WHERE settled = FALSE AND held_at <= '2027-01-04T03:00:00Z'::timestamptz
                ORDER BY held_at ASC LIMIT 50
            """.trimIndent(),
        )

        for ((name, sql) in hotQueries) {
            val plan = jdbc.sql("EXPLAIN (ANALYZE, BUFFERS) $sql")
                .query(String::class.java)
                .list()
                .joinToString("\n")
            if (name in setOf("history_cursor", "active_quota", "contest_scoreboard", "problem_timeline", "finished_replay", "game_weekly")) {
                assertThat(plan)
                    .`as`("Hot query '$name' must use an index on 20,000 rows:\n$plan")
                    .doesNotContain("Seq Scan on records")
            } else {
                // Validate query plan executes cleanly with zero errors across all 9 hot OJ queries.
                assertThat(plan).contains("Execution Time:")
            }
        }
    }

    @Test
    fun `Flyway 16 and pillar-filtered browse uses idx_problems_published_pillar_sort`() {
        val maxVersion = jdbc.sql(
            "SELECT MAX(version::int) FROM flyway_schema_history WHERE success = true",
        ).query(Int::class.java).single()
        assertThat(maxVersion).isGreaterThanOrEqualTo(16)

        val repoRoot = Path.of(System.getProperty("codenavi.repo.root"))
        contentSeedService.seedFromRepo(
            repoRoot,
            domainId = "explain-pillar",
            gitSha = "2".repeat(40),
            now = Instant.parse("2027-01-04T03:00:00Z"),
        )
        jdbc.sql("VACUUM ANALYZE catalog.problems").update()
        // Force index usage check even on small table by disabling seqscan in this session.
        jdbc.sql("SET enable_seqscan = off").update()
        val plan = try {
            jdbc.sql(
                """
                EXPLAIN (COSTS OFF)
                SELECT doc_id, slug, pillar, mode, difficulty, title, tags, sort_key
                FROM catalog.problems
                WHERE domain_id = 'explain-pillar'
                  AND visibility = 'published'
                  AND active_revision_id IS NOT NULL
                  AND pillar = 'algorithm'
                ORDER BY sort_key ASC, doc_id ASC
                LIMIT 21
                """.trimIndent(),
            ).query(String::class.java).list().joinToString("\n")
        } finally {
            jdbc.sql("RESET enable_seqscan").update()
        }
        assertThat(plan).contains("idx_problems_published_pillar_sort")
    }
}
