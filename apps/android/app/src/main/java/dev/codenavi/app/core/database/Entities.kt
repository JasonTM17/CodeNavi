package dev.codenavi.app.core.database

import androidx.room.ColumnInfo
import androidx.room.Entity

/**
 * Cached catalog rows are scoped by accountId. Public guest cache uses a dedicated non-account key
 * ([GUEST_CATALOG_ACCOUNT_KEY]) and never mixes with signed-in account rows.
 * NO token columns exist here (or in any Room table).
 */
@Entity(tableName = "catalog_cache", primaryKeys = ["accountId", "problemId"])
data class CatalogCacheEntity(
    val accountId: String,
    val problemId: Int,
    val title: String,
    val mode: String,
    val modeRaw: String,
    val enumDegraded: Boolean,
    val difficulty: String,
    val revisionId: String,
    val bestStars: Int?,
    val bookmarked: Boolean,
    val domainId: String = "default",
    val cachedAtEpochMs: Long,
    @ColumnInfo(defaultValue = "0")
    val isStale: Boolean = false,
) {
    companion object {
        const val GUEST_CATALOG_ACCOUNT_KEY = "guest_public"
    }
}

@Entity(tableName = "drafts", primaryKeys = ["accountId", "mode", "problemId", "revisionId"])
data class DraftEntity(
    val accountId: String,
    val problemId: Int,
    val revisionId: String,
    val sourceText: String,
    val cursorPosition: Int,
    val baseVersion: String,
    val updatedAtEpochMs: Long,
    @ColumnInfo(defaultValue = "-1")
    val selectionEnd: Int = -1,
    @ColumnInfo(defaultValue = "''")
    val mode: String = "",
)
