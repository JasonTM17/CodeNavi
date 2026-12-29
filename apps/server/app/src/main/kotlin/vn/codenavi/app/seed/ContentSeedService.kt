package vn.codenavi.app.seed

import com.fasterxml.jackson.databind.ObjectMapper
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional
import vn.codenavi.authoring.api.AuthoringApi
import vn.codenavi.catalog.api.ProblemReadPort
import vn.codenavi.catalog.api.SeedProblemCommand
import vn.codenavi.platform.domain.CryptoDigest
import java.nio.file.Files
import java.nio.file.Path
import java.sql.Timestamp
import java.time.Instant

data class ContentSeedSummary(
    val problemsSeeded: Int,
    val byPillar: Map<String, Int>,
)

/**
 * Seeds all 99 CodeNavi problems directly from Git (content/problems) into PostgreSQL 17.
 * Zero MongoDB ETL involved (ADR 0015 v2 #1).
 */
@Service
class ContentSeedService(
    private val authoringApi: AuthoringApi,
    private val problemReadPort: ProblemReadPort,
    private val jdbc: JdbcClient,
    private val objectMapper: ObjectMapper,
) {
    @Transactional
    fun seedFromRepo(repoRoot: Path, domainId: String = "default", gitSha: String = "0".repeat(40), now: Instant = Instant.now()): ContentSeedSummary {
        val problemsRoot = repoRoot.resolve("content/problems")
        val pillarDirs = listOf(
            Triple("algorithms", "algorithm", "problem.json"),
            Triple("sql", "sql", "manifest.json"),
            Triple("design-patterns", "patterns", "problem.json"),
            Triple("system-design", "sysdesign", "problem.json"),
        )

        var nextDocId = 1
        val counts = linkedMapOf<String, Int>()
        for ((folder, pillar, manifestName) in pillarDirs) {
            val dir = problemsRoot.resolve(folder)
            if (!Files.isDirectory(dir)) continue
            val entries = Files.list(dir).use { stream ->
                stream.filter { Files.isDirectory(it) && Files.isRegularFile(it.resolve(manifestName)) }
                    .sorted()
                    .toList()
            }
            var pillarCount = 0
            for (entry in entries) {
                val raw = Files.readString(entry.resolve(manifestName))
                val tree = objectMapper.readTree(raw)
                val slug = "$pillar-${entry.fileName}"
                val title = tree.path("title").asText(entry.fileName.toString())
                val mode = tree.path("mode").asText("unknown")
                val difficulty = tree.path("difficulty").asText("medium")
                val tags = tree.path("tags").mapNotNull { it.asText(null) }
                val digest = CryptoDigest.sha256Hex(raw)
                val docId = resolveStableDocId(tree, nextDocId)
                nextDocId = maxOf(nextDocId, docId + 1)

                val existingRev = authoringApi.findRevisionIdByDigest(domainId, docId, digest)

                val revId = existingRev ?: authoringApi.createRevision(
                    domainId = domainId,
                    problemId = docId,
                    authorUid = 0L,
                    contentDigest = digest,
                    manifest = mapOf(
                        "slug" to slug,
                        "pillar" to pillar,
                        "mode" to mode,
                        "title" to title,
                    ),
                    status = "validated",
                    now = now,
                )

                if (existingRev == null) {
                    authoringApi.publishRevision(
                        domainId = domainId,
                        problemId = docId,
                        revisionId = revId,
                        expectedEpoch = null,
                        actorUid = 0L,
                        actorRole = "system",
                        requestId = "seed-$docId",
                        reason = "git-content-seed",
                        now = now,
                    )
                }

                problemReadPort.upsertFromSeed(
                    SeedProblemCommand(
                        domainId = domainId,
                        docId = docId,
                        slug = slug,
                        pillar = pillar,
                        mode = mode,
                        difficulty = difficulty,
                        title = title,
                        tags = tags,
                        activeRevisionId = revId,
                        sortKey = docId,
                        visibility = "published",
                        metadata = mapOf("sourceDir" to "$folder/${entry.fileName}"),
                    ),
                    now,
                )
                pillarCount++
            }
            counts[pillar] = pillarCount
        }

        val total = counts.values.sum()
        val seedKey = CryptoDigest.sha256Hex("$gitSha|$domainId|$total")
        jdbc.sql(
            """
            INSERT INTO platform.content_seed_runs (seed_key, git_sha, problem_count, level_count, status, applied_at)
            VALUES (:seedKey, :gitSha, :problemCount, :levelCount, 'applied', :now)
            ON CONFLICT (seed_key) DO UPDATE SET status = 'verified', applied_at = EXCLUDED.applied_at
            """.trimIndent(),
        )
            .param("seedKey", seedKey)
            .param("gitSha", gitSha.padEnd(40, '0').take(40))
            .param("problemCount", total)
            .param("levelCount", total)
            .param("now", Timestamp.from(now))
            .update()

        return ContentSeedSummary(problemsSeeded = total, byPillar = counts)
    }

    private fun resolveStableDocId(tree: com.fasterxml.jackson.databind.JsonNode, fallback: Int): Int {
        val declared = tree.path("id")
        if (declared.isIntegralNumber && declared.canConvertToInt() && declared.asInt() > 0) {
            return declared.asInt()
        }
        val legacyDocId = tree.path("docId")
        if (legacyDocId.isIntegralNumber && legacyDocId.canConvertToInt() && legacyDocId.asInt() > 0) {
            return legacyDocId.asInt()
        }
        return fallback
    }
}
