package vn.codenavi.catalog.infrastructure.postgres

import com.fasterxml.jackson.databind.ObjectMapper
import org.springframework.jdbc.core.simple.JdbcClient
import vn.codenavi.catalog.api.CatalogPage
import vn.codenavi.catalog.api.ProblemCard
import vn.codenavi.catalog.api.ProblemReadPort
import vn.codenavi.catalog.api.PublicProblemDetail
import vn.codenavi.catalog.api.SeedProblemCommand
import vn.codenavi.platform.domain.ConflictError
import vn.codenavi.platform.domain.UuidV7
import vn.codenavi.platform.postgres.PgErrors
import java.sql.Timestamp
import java.time.Instant
import java.util.UUID

class PostgresCatalogRepository(
    private val jdbc: JdbcClient,
    private val objectMapper: ObjectMapper,
) : ProblemReadPort {

    override fun listPublished(
        domainId: String,
        afterSortKey: Int?,
        afterDocId: Int?,
        limit: Int,
        pillar: String?,
    ): CatalogPage = listPublishedPage(domainId, afterSortKey, afterDocId, limit, pillar, offset = 0)

    override fun listPublishedPage(
        domainId: String,
        afterSortKey: Int?,
        afterDocId: Int?,
        limit: Int,
        pillar: String?,
        offset: Int,
    ): CatalogPage {
        val safeLimit = limit.coerceIn(1, 100)
        val safeOffset = if (afterSortKey == null && afterDocId == null && offset > 0) offset else 0
        val countSql = buildString {
            append(
                """
                SELECT COUNT(*)
                FROM catalog.problems
                WHERE domain_id = :domainId
                  AND visibility = 'published'
                  AND active_revision_id IS NOT NULL
                """.trimIndent(),
            )
            if (pillar != null) append(" AND pillar = :pillar")
        }
        var countSpec = jdbc.sql(countSql).param("domainId", domainId)
        if (pillar != null) countSpec = countSpec.param("pillar", pillar)
        val total = countSpec.query(Int::class.java).single()

        val sql = buildString {
            append(
                """
                SELECT doc_id, slug, pillar, mode, difficulty, title, tags, sort_key
                FROM catalog.problems
                WHERE domain_id = :domainId
                  AND visibility = 'published'
                  AND active_revision_id IS NOT NULL
                """.trimIndent(),
            )
            if (pillar != null) append(" AND pillar = :pillar")
            if (afterSortKey != null && afterDocId != null) {
                append(" AND (sort_key, doc_id) > (:afterSortKey, :afterDocId)")
            }
            append(" ORDER BY sort_key ASC, doc_id ASC LIMIT :fetchLimit")
            if (safeOffset > 0) append(" OFFSET :offset")
        }
        var spec = jdbc.sql(sql)
            .param("domainId", domainId)
            .param("fetchLimit", safeLimit + 1)
        if (pillar != null) spec = spec.param("pillar", pillar)
        if (afterSortKey != null && afterDocId != null) {
            spec = spec.param("afterSortKey", afterSortKey).param("afterDocId", afterDocId)
        }
        if (safeOffset > 0) spec = spec.param("offset", safeOffset)
        val rows = spec.query { rs, _ ->
            val tagsArr = rs.getArray("tags")?.array as? Array<*>
            ProblemCard(
                docId = rs.getInt("doc_id"),
                slug = rs.getString("slug"),
                pillar = rs.getString("pillar"),
                mode = rs.getString("mode"),
                difficulty = rs.getString("difficulty"),
                title = rs.getString("title"),
                tags = tagsArr?.map { it.toString() } ?: emptyList(),
                sortKey = rs.getInt("sort_key"),
            )
        }.list()
        val hasMore = rows.size > safeLimit
        val items = if (hasMore) rows.take(safeLimit) else rows
        val last = if (hasMore) items.lastOrNull() else null
        return CatalogPage(
            items = items,
            nextSortKey = last?.sortKey,
            nextDocId = last?.docId,
            total = total,
            pageSize = safeLimit,
        )
    }

    override fun findPublishedByDocId(domainId: String, docId: Int): PublicProblemDetail? {
        return jdbc.sql(
            """
            SELECT doc_id, slug, pillar, mode, difficulty, title, tags, active_revision_id
            FROM catalog.problems
            WHERE domain_id = :domainId AND doc_id = :docId AND visibility = 'published'
              AND active_revision_id IS NOT NULL
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("docId", docId)
            .query { rs, _ ->
                val tagsArr = rs.getArray("tags")?.array as? Array<*>
                PublicProblemDetail(
                    docId = rs.getInt("doc_id"),
                    slug = rs.getString("slug"),
                    pillar = rs.getString("pillar"),
                    mode = rs.getString("mode"),
                    difficulty = rs.getString("difficulty"),
                    title = rs.getString("title"),
                    tags = tagsArr?.map { it.toString() } ?: emptyList(),
                    activeRevisionId = rs.getObject("active_revision_id", UUID::class.java),
                )
            }
            .optional()
            .orElse(null)
    }

    override fun isAccessible(domainId: String, docId: Int, includeDrafts: Boolean): Boolean {
        val sql = if (includeDrafts) {
            "SELECT EXISTS(SELECT 1 FROM catalog.problems WHERE domain_id = :domainId AND doc_id = :docId)"
        } else {
            "SELECT EXISTS(SELECT 1 FROM catalog.problems WHERE domain_id = :domainId AND doc_id = :docId AND visibility = 'published' AND active_revision_id IS NOT NULL)"
        }
        return jdbc.sql(sql)
            .param("domainId", domainId)
            .param("docId", docId)
            .query(Boolean::class.java)
            .single()
    }

    override fun setBookmark(domainId: String, docId: Int, uid: Long, bookmarked: Boolean, now: Instant) {
        if (bookmarked) {
            jdbc.sql(
                """
                INSERT INTO catalog.bookmarks (domain_id, pid, uid, created_at)
                VALUES (:domainId, :pid, :uid, :now)
                ON CONFLICT (domain_id, pid, uid) DO NOTHING
                """.trimIndent(),
            )
                .param("domainId", domainId)
                .param("pid", docId)
                .param("uid", uid)
                .param("now", Timestamp.from(now))
                .update()
        } else {
            jdbc.sql("DELETE FROM catalog.bookmarks WHERE domain_id = :domainId AND pid = :pid AND uid = :uid")
                .param("domainId", domainId)
                .param("pid", docId)
                .param("uid", uid)
                .update()
        }
    }

    override fun isBookmarked(domainId: String, docId: Int, uid: Long): Boolean {
        return jdbc.sql(
            "SELECT EXISTS(SELECT 1 FROM catalog.bookmarks WHERE domain_id = :domainId AND pid = :pid AND uid = :uid)",
        )
            .param("domainId", domainId)
            .param("pid", docId)
            .param("uid", uid)
            .query(Boolean::class.java)
            .single()
    }

    override fun listBookmarkedDocIds(domainId: String, uid: Long): Set<Int> {
        return jdbc.sql(
            "SELECT pid FROM catalog.bookmarks WHERE domain_id = :domainId AND uid = :uid",
        )
            .param("domainId", domainId)
            .param("uid", uid)
            .query(Int::class.java)
            .list()
            .toSet()
    }

    override fun upsertFromSeed(command: SeedProblemCommand, now: Instant) {
        val id = UuidV7.generate(now)
        val metaJson = objectMapper.writeValueAsString(command.metadata)
        jdbc.sql(
            """
            INSERT INTO catalog.problems (
                id, domain_id, doc_id, slug, pillar, mode, difficulty, title, tags,
                active_revision_id, visibility, sort_key, metadata, created_at, updated_at
            ) VALUES (
                :id, :domainId, :docId, :slug, :pillar, :mode, :difficulty, :title, :tags,
                :activeRevId, :visibility, :sortKey, :metadata::jsonb, :now, :now
            )
            ON CONFLICT (domain_id, doc_id) DO UPDATE
            SET slug = EXCLUDED.slug,
                pillar = EXCLUDED.pillar,
                mode = EXCLUDED.mode,
                difficulty = EXCLUDED.difficulty,
                title = EXCLUDED.title,
                tags = EXCLUDED.tags,
                active_revision_id = EXCLUDED.active_revision_id,
                visibility = EXCLUDED.visibility,
                sort_key = EXCLUDED.sort_key,
                metadata = EXCLUDED.metadata,
                updated_at = EXCLUDED.updated_at
            """.trimIndent(),
        )
            .param("id", id)
            .param("domainId", command.domainId)
            .param("docId", command.docId)
            .param("slug", command.slug)
            .param("pillar", command.pillar)
            .param("mode", command.mode)
            .param("difficulty", command.difficulty)
            .param("title", command.title)
            .param("tags", command.tags.toTypedArray())
            .param("activeRevId", command.activeRevisionId)
            .param("visibility", command.visibility)
            .param("sortKey", command.sortKey)
            .param("metadata", metaJson)
            .param("now", Timestamp.from(now))
            .update()
    }

    override fun listPublishedDocIds(domainId: String): Set<Int> {
        return jdbc.sql(
            """
            SELECT doc_id
            FROM catalog.problems
            WHERE domain_id = :domainId
              AND visibility = 'published'
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .query(Int::class.java)
            .list()
            .toSet()
    }

    override fun updatePublicationState(
        domainId: String,
        docId: Int,
        activeRevisionId: UUID?,
        visibility: String,
        now: Instant,
    ): Int {
        return jdbc.sql(
            """
            UPDATE catalog.problems
            SET active_revision_id = :activeRevId,
                visibility = :visibility,
                updated_at = :now
            WHERE domain_id = :domainId AND doc_id = :docId
            """.trimIndent(),
        )
            .param("activeRevId", activeRevisionId)
            .param("visibility", visibility)
            .param("now", Timestamp.from(now))
            .param("domainId", domainId)
            .param("docId", docId)
            .update()
    }

    override fun upsertPublishedFromAuthoring(
        domainId: String,
        docId: Int,
        activeRevisionId: UUID,
        manifest: Map<String, Any?>,
        now: Instant,
    ): Int {
        val updated = updatePublicationState(domainId, docId, activeRevisionId, "published", now)
        if (updated > 0) {
            // A23: publishing an existing catalog row used to leave the seed metadata in place
            // forever. Back-fill only the fields the revision manifest actually carries, so an
            // edited title/difficulty/tags/mode is picked up on re-publish while absent keys keep
            // the stored value. `slug` is never rewritten: it is the public URL identity of the doc.
            backfillAuthoringMetadata(domainId, docId, manifest, now)
            return updated
        }

        val mode = (manifest["mode"] as? String)?.trim()?.takeIf { it.isNotEmpty() } ?: "stdin_stdout"
        val pillar = resolvePillar(manifest["pillar"] as? String, mode)
        val rawSlug = (manifest["slug"] as? String)?.trim()?.takeIf { it.isNotEmpty() }
            ?: "problem-$docId"
        val slug = sanitizeSlug(rawSlug, docId)
        val title = (manifest["title"] as? String)?.trim()?.takeIf { it.isNotEmpty() }
            ?: "Problem $docId"
        val difficulty = (manifest["difficulty"] as? String)?.trim()?.takeIf { it.isNotEmpty() }
            ?: "medium"
        val tags = (manifest["tags"] as? List<*>)
            ?.mapNotNull { (it as? String)?.trim()?.takeIf(String::isNotEmpty) }
            ?: emptyList()
        val id = UuidV7.generate(now)
        val metadataJson = objectMapper.writeValueAsString(mapOf("source" to "authoring"))

        val inserted = try {
            jdbc.sql(
                """
                INSERT INTO catalog.problems (
                    id, domain_id, doc_id, slug, pillar, mode, difficulty, title, tags,
                    active_revision_id, visibility, sort_key, metadata, created_at, updated_at
                ) VALUES (
                    :id, :domainId, :docId, :slug, :pillar, :mode, :difficulty, :title, :tags,
                    :activeRevId, 'published', :sortKey, :metadata::jsonb, :now, :now
                )
                ON CONFLICT (domain_id, doc_id) DO UPDATE
                SET active_revision_id = EXCLUDED.active_revision_id,
                    visibility = 'published',
                    metadata = catalog.problems.metadata || EXCLUDED.metadata,
                    updated_at = EXCLUDED.updated_at
                """.trimIndent(),
            )
                .param("id", id)
                .param("domainId", domainId)
                .param("docId", docId)
                .param("slug", slug)
                .param("pillar", pillar)
                .param("mode", mode)
                .param("difficulty", difficulty)
                .param("title", title)
                .param("tags", tags.toTypedArray())
                .param("activeRevId", activeRevisionId)
                .param("sortKey", docId)
                .param("metadata", metadataJson)
                .param("now", Timestamp.from(now))
                .update()
        } catch (ex: Exception) {
            if (PgErrors.isUniqueViolation(ex)) throw ConflictError("SLUG_CONFLICT")
            throw ex
        }
        return inserted
    }

    /**
     * A23: re-publishing an already catalogued doc keeps the seed row's title/difficulty/tags/mode
     * forever. This applies the manifest-carried overrides in place. Only present keys are written,
     * `slug` is never touched (public URL identity), and the column names come from a fixed
     * allow-list, never from the manifest.
     */
    private fun backfillAuthoringMetadata(
        domainId: String,
        docId: Int,
        manifest: Map<String, Any?>,
        now: Instant,
    ): Int {
        val columns = authoringOverrides(manifest)
        if (columns.isEmpty()) return 0
        val assignments = columns.keys.joinToString(", ") { key -> "$key = :$key" }
        var spec = jdbc.sql(
            """
            UPDATE catalog.problems
            SET $assignments, updated_at = :now
            WHERE domain_id = :domainId AND doc_id = :docId
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("docId", docId)
            .param("now", Timestamp.from(now))
        columns.forEach { (key, value) ->
            spec = if (key == "tags") {
                spec.param(key, (value as List<*>).map { it.toString() }.toTypedArray())
            } else {
                spec.param(key, value)
            }
        }
        return spec.update()
    }

    /**
     * A23: the catalog columns a revision manifest may overwrite. Absent or blank keys are omitted
     * so an existing stored value is preserved; `slug` is intentionally not part of this set.
     *
     * Pure projection (no I/O) so it is unit-testable without a database.
     */
    internal fun authoringOverrides(manifest: Map<String, Any?>): Map<String, Any> {
        val mode = (manifest["mode"] as? String)?.trim()?.takeIf(String::isNotEmpty)
        val explicitPillar = (manifest["pillar"] as? String)?.trim()?.lowercase()
            ?.takeIf { it in ALLOWED_PILLARS }
        val pillar = explicitPillar ?: mode?.let { derivePillar(it) }
        val columns = linkedMapOf<String, Any>()
        if (pillar != null) columns["pillar"] = pillar
        if (mode != null) columns["mode"] = mode
        (manifest["difficulty"] as? String)?.trim()?.takeIf(String::isNotEmpty)
            ?.let { columns["difficulty"] = it }
        (manifest["title"] as? String)?.trim()?.takeIf(String::isNotEmpty)
            ?.let { columns["title"] = it }
        (manifest["tags"] as? List<*>)
            ?.let { raw ->
                columns["tags"] = raw.mapNotNull { tag -> (tag as? String)?.trim()?.takeIf(String::isNotEmpty) }
            }
        return columns
    }

    private fun resolvePillar(rawPillar: String?, mode: String): String {
        val normalized = rawPillar?.trim()?.lowercase()
        if (normalized in ALLOWED_PILLARS) return normalized!!
        return derivePillar(mode)
    }

    private fun derivePillar(mode: String): String = when (mode) {
        "sql_query" -> "sql"
        "design_pattern" -> "patterns"
        "system_design" -> "sysdesign"
        else -> "algorithm"
    }

    private fun sanitizeSlug(raw: String, docId: Int): String {
        val cleaned = raw.lowercase()
            .replace(Regex("[^a-z0-9_-]+"), "-")
            .trim('-')
        return if (cleaned.isNotEmpty()) cleaned else "problem-$docId"
    }

    companion object {
        private val ALLOWED_PILLARS = setOf("algorithm", "sql", "patterns", "sysdesign")
    }
}
