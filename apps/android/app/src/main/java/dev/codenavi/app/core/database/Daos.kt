package dev.codenavi.app.core.database

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import kotlinx.coroutines.flow.Flow

@Dao
interface CatalogDao {
    @Query("SELECT * FROM catalog_cache WHERE accountId = :accountId ORDER BY problemId ASC")
    fun observeCatalog(accountId: String): Flow<List<CatalogCacheEntity>>

    @Query("SELECT * FROM catalog_cache WHERE accountId = :accountId ORDER BY problemId ASC")
    suspend fun getCatalogOnce(accountId: String): List<CatalogCacheEntity>

    @Query("SELECT * FROM catalog_cache WHERE accountId = :accountId AND problemId = :problemId LIMIT 1")
    suspend fun getProblem(accountId: String, problemId: Int): CatalogCacheEntity?

    @Query("UPDATE catalog_cache SET bookmarked = :bookmarked WHERE accountId = :accountId AND problemId = :problemId")
    suspend fun updateBookmark(accountId: String, problemId: Int, bookmarked: Boolean): Int

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertAll(items: List<CatalogCacheEntity>)

    @Query("DELETE FROM catalog_cache WHERE accountId = :accountId")
    suspend fun deleteByAccount(accountId: String)

    @Query("UPDATE catalog_cache SET isStale = 1 WHERE accountId = :accountId")
    suspend fun markAllStaleForAccount(accountId: String)
}

@Dao
interface DraftDao {
    @Query(
        "SELECT * FROM drafts WHERE accountId = :accountId AND mode = :mode AND problemId = :problemId AND revisionId = :revisionId LIMIT 1",
    )
    fun observeDraft(
        accountId: String,
        problemId: Int,
        revisionId: String,
        mode: String = "",
    ): Flow<DraftEntity?>

    @Query(
        "SELECT * FROM drafts WHERE accountId = :accountId AND mode = :mode AND problemId = :problemId AND revisionId = :revisionId LIMIT 1",
    )
    suspend fun getDraft(
        accountId: String,
        problemId: Int,
        revisionId: String,
        mode: String = "",
    ): DraftEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertDraft(draft: DraftEntity)

    @Query("DELETE FROM drafts WHERE accountId = :accountId")
    suspend fun deleteByAccount(accountId: String)

    @Query("DELETE FROM drafts WHERE accountId = :guestKey")
    suspend fun clearGuestDrafts(guestKey: String = GUEST_DRAFT_ACCOUNT_KEY)

    companion object {
        const val GUEST_DRAFT_ACCOUNT_KEY = "guest_draft"
    }
}
