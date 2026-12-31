package dev.codenavi.app.core.persistence

import androidx.room.ColumnInfo
import androidx.room.Dao
import androidx.room.Database
import androidx.room.Entity
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.RoomDatabase
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase
import java.nio.charset.StandardCharsets
import java.security.MessageDigest

/**
 * Self-contained Room database used by TC-14 migration drills (v1 -> v2).
 * Separate from tracked CodeNaviDatabase; exportSchema = false leaves tracked app/schemas untouched.
 */
@Entity(tableName = "drill_drafts", primaryKeys = ["accountId", "problemId", "revisionId"])
data class DrillDraftEntity(
    val accountId: String,
    val problemId: Int,
    val revisionId: String,
    val sourceText: String,
    val cursorPosition: Int,
    val baseVersion: String,
    val updatedAtEpochMs: Long,
    @ColumnInfo(defaultValue = "''")
    val migrationNote: String = "",
)

@Dao
interface DrillDraftDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    fun putAll(items: List<DrillDraftEntity>)

    @Query("SELECT * FROM drill_drafts ORDER BY accountId ASC, problemId ASC, revisionId ASC")
    fun listAll(): List<DrillDraftEntity>

    @Query("SELECT COUNT(*) FROM drill_drafts")
    fun count(): Int
}

@Database(entities = [DrillDraftEntity::class], version = 2, exportSchema = false)
abstract class MigrationDrillDatabase : RoomDatabase() {
    abstract fun drillDraftDao(): DrillDraftDao
}

/**
 * Expand-only 1 -> 2 migration with deterministic checkpoints between partial row backfills so tests can
 * inject a fault after uncommitted DDL + partial backfill inside Room's migration transaction.
 */
fun buildDrillMigration1To2(onCheckpoint: ((String) -> Unit)? = null): Migration =
    object : Migration(1, 2) {
        override fun migrate(db: SupportSQLiteDatabase) {
            db.execSQL("ALTER TABLE drill_drafts ADD COLUMN migrationNote TEXT NOT NULL DEFAULT ''")
            db.execSQL("UPDATE drill_drafts SET migrationNote = 'mig:' || rowid WHERE (rowid % 2) = 1")
            onCheckpoint?.invoke("after_first_half_backfill")
            db.execSQL("UPDATE drill_drafts SET migrationNote = 'mig:' || rowid WHERE (rowid % 2) = 0")
            onCheckpoint?.invoke("after_second_half_backfill")
        }
    }

val DRILL_MIGRATION_1_2: Migration get() = buildDrillMigration1To2()

/** Canonical length-prefixed SHA-256 checksum over ordered row cell values (delimiter-collision free). */
object DraftIntegrityChecksum {
    fun compute(rows: List<List<String>>): String {
        val sorted = rows.sortedWith(compareBy({ it.getOrElse(0) { "" } }, { it.getOrElse(1) { "" } }, { it.getOrElse(2) { "" } }))
        val digest = MessageDigest.getInstance("SHA-256")
        for (row in sorted) {
            for (cell in row) {
                val bytes = cell.toByteArray(StandardCharsets.UTF_8)
                val prefix = "${bytes.size}:".toByteArray(StandardCharsets.UTF_8)
                digest.update(prefix)
                digest.update(bytes)
            }
            digest.update(byteArrayOf(0x0A))
        }
        return digest.digest().joinToString("") { "%02x".format(it.toInt() and 0xff) }
    }
}
