package dev.codenavi.app.core.database

import androidx.room.Database
import androidx.room.RoomDatabase

@Database(
    entities = [CatalogCacheEntity::class, DraftEntity::class],
    version = 2,
    exportSchema = true,
)
abstract class CodeNaviDatabase : RoomDatabase() {
    abstract fun catalogDao(): CatalogDao
    abstract fun draftDao(): DraftDao
}

