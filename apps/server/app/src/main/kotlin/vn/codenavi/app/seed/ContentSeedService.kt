package vn.codenavi.app.seed

import com.fasterxml.jackson.core.type.TypeReference
import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional
import vn.codenavi.authoring.api.AuthoringApi
import vn.codenavi.catalog.api.ProblemReadPort
import vn.codenavi.catalog.api.SeedProblemCommand
import vn.codenavi.platform.domain.CryptoDigest
import vn.codenavi.platform.postgres.AdvisoryLocks
import java.nio.file.Files
import java.nio.file.Path
import java.sql.Timestamp
import java.time.Instant

data class ContentSeedSummary(
    val problemsSeeded: Int,
    val byPillar: Map<String, Int>,
)

/**
 * Seeds all 4-pillar CodeNavi problems (`content/problems`) and game campaign metadata
 * (`content/game`) directly from Git into PostgreSQL 17. Zero MongoDB ETL involved (ADR 0015 v2 #1).
 */
@Service
class ContentSeedService(
    private val authoringApi: AuthoringApi,
    private val problemReadPort: ProblemReadPort,
    private val jdbc: JdbcClient,
    private val objectMapper: ObjectMapper,
) {
    private val mapType = object : TypeReference<LinkedHashMap<String, Any?>>() {}

    @Transactional
    fun seedFromRepo(repoRoot: Path, domainId: String = "default", gitSha: String = "0".repeat(40), now: Instant = Instant.now()): ContentSeedSummary {
        // LBUG-04: a fleet booting against one database must not seed the same domain twice at
        // once. The transaction-scoped advisory lock serializes concurrent seeds (PgBouncer
        // transaction pooling safe, released on commit/rollback); the loser then sees the
        // committed revisions and only re-verifies them.
        AdvisoryLocks.lockInTransaction(jdbc, "content:seed:$domainId")
        val problemsRoot = repoRoot.resolve("content/problems")
        val pillarDirs = listOf(
            Triple("algorithms", "algorithm", "problem.json"),
            Triple("sql", "sql", "manifest.json"),
            Triple("design-patterns", "patterns", "problem.json"),
            Triple("system-design", "sysdesign", "problem.json"),
        )

        val scanned = mutableListOf<ScannedProblem>()
        val counts = linkedMapOf<String, Int>()
        for ((folder, pillar, manifestName) in pillarDirs) {
            val dir = problemsRoot.resolve(folder)
            if (!Files.isDirectory(dir)) continue
            val stampedIds = readStampedIds(dir)
            val entries = Files.list(dir).use { stream ->
                stream.filter { Files.isDirectory(it) && Files.isRegularFile(it.resolve(manifestName)) }
                    .sorted()
                    .toList()
            }
            var pillarCount = 0
            for (entry in entries) {
                val entrySlug = entry.fileName.toString()
                val raw = Files.readString(entry.resolve(manifestName))
                val tree = objectMapper.readTree(raw)
                val fullManifest = objectMapper.readValue(raw, mapType)
                val slug = "$pillar-$entrySlug"
                val title = tree.path("title").asText(entrySlug)
                val mode = tree.path("mode").asText("unknown")
                val difficulty = tree.path("difficulty").asText("medium")
                val tags = tree.path("tags").mapNotNull { it.asText(null) }
                fullManifest.putIfAbsent("slug", slug)
                fullManifest.putIfAbsent("pillar", pillar)
                fullManifest.putIfAbsent("mode", mode)
                fullManifest.putIfAbsent("title", title)

                // A23: `editorial.md` used to be merged into the manifest *after* the digest was
                // computed, so editing the editorial text never produced a new revision and the
                // published problem kept the old prose. The file now participates in the digest.
                var editorialText: String? = null
                if (!fullManifest.containsKey("editorial")) {
                    val editorialFile = entry.resolve("editorial.md")
                    if (Files.isRegularFile(editorialFile)) {
                        editorialText = Files.readString(editorialFile)
                        fullManifest["editorial"] = mapOf("vi" to editorialText, "en" to editorialText)
                    }
                }

                val explicitId = resolveDeclaredDocId(tree) ?: stampedIds[entrySlug]
                scanned += ScannedProblem(
                    folder = folder,
                    entrySlug = entrySlug,
                    pillar = pillar,
                    slug = slug,
                    title = title,
                    mode = mode,
                    difficulty = difficulty,
                    tags = tags,
                    digest = contentDigest(raw, editorialText),
                    manifest = fullManifest,
                    explicitDocId = explicitId,
                )
                pillarCount++
            }
            counts[pillar] = pillarCount
        }

        val reserved = scanned.mapNotNull { it.explicitDocId }.toMutableSet()
        val assigned = mutableSetOf<Int>()
        var nextFree = 1

        for (item in scanned) {
            val docId = item.explicitDocId ?: run {
                while (nextFree in reserved || nextFree in assigned) nextFree++
                nextFree
            }
            require(assigned.add(docId)) { "Duplicate problemId $docId at ${item.folder}/${item.entrySlug}" }

            val existingRev = authoringApi.findRevisionIdByDigest(domainId, docId, item.digest)
            val revId = existingRev ?: authoringApi.createRevision(
                domainId = domainId,
                problemId = docId,
                authorUid = 0L,
                contentDigest = item.digest,
                manifest = item.manifest,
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
            } else {
                // A23: an existing revision did not mean `authoring.publications` agreed with it.
                // The catalog row is published from `revId` unconditionally below, so the
                // publication row must point at the same revision — otherwise public revision
                // reads and epoch checks resolve a different problem body than the catalog serves.
                // Only the seeded `validated` revision is re-published, and only when the
                // publication is missing or points elsewhere, so a matching publication keeps its
                // control epoch (no per-boot churn).
                val publication = authoringApi.findPublication(domainId, docId)
                val revision = authoringApi.findRevision(domainId, docId, revId)
                if (revision?.status == "validated" && publication?.activeRevisionId != revId) {
                    authoringApi.publishRevision(
                        domainId = domainId,
                        problemId = docId,
                        revisionId = revId,
                        expectedEpoch = publication?.controlEpoch,
                        actorUid = 0L,
                        actorRole = "system",
                        requestId = "seed-sync-$docId",
                        reason = "git-content-seed-publication-sync",
                        now = now,
                    )
                }
            }

            problemReadPort.upsertFromSeed(
                SeedProblemCommand(
                    domainId = domainId,
                    docId = docId,
                    slug = item.slug,
                    pillar = item.pillar,
                    mode = item.mode,
                    difficulty = item.difficulty,
                    title = item.title,
                    tags = item.tags,
                    activeRevisionId = revId,
                    sortKey = docId,
                    visibility = "published",
                    metadata = mapOf("sourceDir" to "${item.folder}/${item.entrySlug}"),
                ),
                now,
            )
        }

        val total = counts.values.sum()
        val gameSummary = readGameManifestSummary(repoRoot)
        val levelCount = gameSummary.levelCount ?: total
        val seedKey = CryptoDigest.sha256Hex("$gitSha|$domainId|$total|$levelCount|${gameSummary.digestSuffix}")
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
            .param("levelCount", levelCount)
            .param("now", Timestamp.from(now))
            .update()

        return ContentSeedSummary(problemsSeeded = total, byPillar = counts)
    }

    private fun readStampedIds(trackDir: Path): Map<String, Int> {
        val catalogFile = trackDir.resolve("catalog.json")
        if (!Files.isRegularFile(catalogFile)) return emptyMap()
        val tree = runCatching { objectMapper.readTree(Files.readString(catalogFile)) }.getOrNull() ?: return emptyMap()
        val out = linkedMapOf<String, Int>()
        for (entry in tree.path("problems")) {
            val slug = entry.path("slug").takeIf { it.isTextual }?.asText()
                ?: entry.path("id").takeIf { it.isTextual }?.asText()
                ?: continue
            val pid = entry.path("problemId")
            if (pid.isIntegralNumber && pid.canConvertToInt() && pid.asInt() > 0) {
                out[slug] = pid.asInt()
            }
        }
        return out
    }

    private fun readGameManifestSummary(repoRoot: Path): GameManifestSummary {
        val gameDir = repoRoot.resolve("content/game")
        val campaignPath = gameDir.resolve("campaign.json")
        val topicsPath = gameDir.resolve("topics.json")
        var levelCount: Int? = null
        val digestParts = mutableListOf<String>()
        if (Files.isRegularFile(campaignPath)) {
            val raw = Files.readString(campaignPath)
            val tree = runCatching { objectMapper.readTree(raw) }.getOrNull()
            val levels = tree?.path("levels")?.size()
            if (levels != null && levels > 0) levelCount = levels
            digestParts += CryptoDigest.sha256Hex(raw)
        }
        if (Files.isRegularFile(topicsPath)) {
            digestParts += CryptoDigest.sha256Hex(Files.readString(topicsPath))
        }
        return GameManifestSummary(levelCount, digestParts.joinToString("|"))
    }

    private fun resolveDeclaredDocId(tree: JsonNode): Int? {
        val declared = tree.path("id")
        if (declared.isIntegralNumber && declared.canConvertToInt() && declared.asInt() > 0) {
            return declared.asInt()
        }
        val legacyDocId = tree.path("docId")
        if (legacyDocId.isIntegralNumber && legacyDocId.canConvertToInt() && legacyDocId.asInt() > 0) {
            return legacyDocId.asInt()
        }
        return null
    }

    private data class ScannedProblem(
        val folder: String,
        val entrySlug: String,
        val pillar: String,
        val slug: String,
        val title: String,
        val mode: String,
        val difficulty: String,
        val tags: List<String>,
        val digest: String,
        val manifest: Map<String, Any?>,
        val explicitDocId: Int?,
    )

    private data class GameManifestSummary(
        val levelCount: Int?,
        val digestSuffix: String,
    )

    internal companion object {
        internal fun contentDigest(manifestRaw: String, editorialText: String?): String {
            if (editorialText == null) return CryptoDigest.sha256Hex(manifestRaw)
            // Normalize line endings so the same Git content hashes identically on Windows and
            // Linux checkouts; the digest decides whether a new revision is written.
            val normalizedEditorial = editorialText.replace("\r\n", "\n").replace('\r', '\n')
            return CryptoDigest.sha256Hex("$manifestRaw\n--editorial.md--\n$normalizedEditorial")
        }
    }
}
