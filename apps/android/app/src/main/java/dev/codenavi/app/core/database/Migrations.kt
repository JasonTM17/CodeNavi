package dev.codenavi.app.core.database

import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase

/** Expand-only 1 -> 2 migration: adds stale marker to catalog cache and selectionEnd to drafts. */
val MIGRATION_1_2: Migration = object : Migration(1, 2) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL("ALTER TABLE drafts ADD COLUMN selectionEnd INTEGER NOT NULL DEFAULT -1")
        db.execSQL("ALTER TABLE catalog_cache ADD COLUMN isStale INTEGER NOT NULL DEFAULT 0")
    }
}

/**
 * 2 -> 3 migration: add mode to drafts and widen the primary key to (accountId, mode, problemId, revisionId).
 * Non-destructive: existing v2 rows are copied with mode = '' (legacy default), then the old table is replaced.
 */
val MIGRATION_2_3: Migration = object : Migration(2, 3) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL(
            "CREATE TABLE IF NOT EXISTS `drafts_new` (" +
                "`accountId` TEXT NOT NULL, " +
                "`problemId` INTEGER NOT NULL, " +
                "`revisionId` TEXT NOT NULL, " +
                "`sourceText` TEXT NOT NULL, " +
                "`cursorPosition` INTEGER NOT NULL, " +
                "`baseVersion` TEXT NOT NULL, " +
                "`updatedAtEpochMs` INTEGER NOT NULL, " +
                "`selectionEnd` INTEGER NOT NULL DEFAULT -1, " +
                "`mode` TEXT NOT NULL DEFAULT '', " +
                "PRIMARY KEY(`accountId`, `mode`, `problemId`, `revisionId`))",
        )
        db.execSQL(
            "INSERT INTO `drafts_new` " +
                "(`accountId`, `problemId`, `revisionId`, `sourceText`, `cursorPosition`, `baseVersion`, `updatedAtEpochMs`, `selectionEnd`, `mode`) " +
                "SELECT `accountId`, `problemId`, `revisionId`, `sourceText`, `cursorPosition`, `baseVersion`, `updatedAtEpochMs`, `selectionEnd`, '' " +
                "FROM `drafts`",
        )
        db.execSQL("DROP TABLE `drafts`")
        db.execSQL("ALTER TABLE `drafts_new` RENAME TO `drafts`")
    }
}

val ALL_MIGRATIONS: Array<Migration> = arrayOf(MIGRATION_1_2, MIGRATION_2_3)
