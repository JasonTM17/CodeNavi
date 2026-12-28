package vn.codenavi.game.service

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import org.springframework.stereotype.Component
import vn.codenavi.game.domain.CampaignLevel
import vn.codenavi.game.domain.CampaignManifest
import vn.codenavi.game.domain.CampaignRules
import vn.codenavi.game.domain.CampaignWorld
import java.nio.file.Files
import java.nio.file.Path

/**
 * Loads the authoritative campaign manifest (`content/game/campaign.json`) when the repository
 * content is available, with the same defensive normalization as the Node campaign loader.
 * If the file is absent the caller falls back to deriving levels from the published catalog.
 */
@Component
class CampaignManifestProvider(
    private val objectMapper: ObjectMapper,
) {
    @Volatile
    private var cached: CampaignManifest? = null

    fun loadFromRepo(): CampaignManifest? {
        cached?.let { return it }
        val manifestPath = locateManifest() ?: return null
        val parsed = try {
            objectMapper.readTree(Files.readString(manifestPath))
        } catch (_: Exception) {
            return null
        } ?: return null
        val manifest = parse(parsed)
        if (manifest.levels.isEmpty()) return null
        cached = manifest
        return manifest
    }

    private fun locateManifest(): Path? {
        val relative = Path.of("content", "game", "campaign.json")
        val candidates = mutableListOf<Path>()
        System.getProperty("codenavi.repo.root")?.takeIf { it.isNotBlank() }?.let { root ->
            candidates.add(Path.of(root).resolve(relative))
        }
        System.getenv("CODENAVI_REPO_ROOT")?.takeIf { it.isNotBlank() }?.let { root ->
            candidates.add(Path.of(root).resolve(relative))
        }
        var dir: Path? = Path.of(System.getProperty("user.dir")).toAbsolutePath().normalize()
        var depth = 0
        while (dir != null && depth < 8) {
            candidates.add(dir.resolve(relative))
            dir = dir.parent
            depth += 1
        }
        return candidates.firstOrNull { Files.isRegularFile(it) }
    }

    private fun parse(root: JsonNode): CampaignManifest {
        val rulesNode = root.path("rules")
        val ratio = rulesNode.path("worldUnlockStarRatio").asDouble(Double.NaN)
        val quota = rulesNode.path("dailyRunQuota").asInt(-1)
        val cap = rulesNode.path("solutionHintStarCap").asInt(-1)
        val rules = CampaignRules(
            worldUnlockStarRatio = if (ratio > 0.0 && ratio <= 1.0) ratio else 0.7,
            dailyRunQuota = if (quota >= 1) quota else 100,
            solutionHintStarCap = if (cap in 0..3) cap else 1,
            timezone = rulesNode.path("timezone").asText("Asia/Ho_Chi_Minh").ifBlank { "Asia/Ho_Chi_Minh" },
        )
        val worlds = root.path("worlds").mapNotNull { node ->
            val id = node.path("id").asText("").trim()
            if (id.isEmpty()) return@mapNotNull null
            val maxStars = node.path("maxStars").asInt(0).coerceAtLeast(0)
            val title = node.path("title").asText("").trim().ifEmpty { id }
            val pillar = node.path("pillar").asText("").trim().ifEmpty { null }
            CampaignWorld(id = id, pillar = pillar, title = title, maxStars = maxStars)
        }
        val levels = root.path("levels").mapNotNull { node ->
            val levelId = node.path("levelId").asText("").trim()
            if (levelId.isEmpty()) return@mapNotNull null
            val worldId = node.path("worldId").asText("").trim()
            CampaignLevel(
                levelId = levelId,
                worldId = worldId,
                chapterId = node.path("chapterId").asText("").trim(),
                isBoss = node.path("isBoss").asBoolean(false),
                pillar = node.path("pillar").asText("").trim(),
                title = node.path("title").asText(null)?.trim()?.ifEmpty { null },
                difficulty = node.path("difficulty").asText(null)?.trim()?.ifEmpty { null },
                topics = node.path("topics").filter { it.isTextual }.map { it.asText() }.filter { it.isNotBlank() }.take(12),
            )
        }
        return CampaignManifest(rules = rules, worlds = worlds, levels = levels)
    }
}
