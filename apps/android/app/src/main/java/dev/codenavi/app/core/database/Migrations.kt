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

val ALL_MIGRATIONS: Array<Migration> = arrayOf(MIGRATION_1_2)
