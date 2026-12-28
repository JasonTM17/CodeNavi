package dev.codenavi.app.core.database

import android.app.Application
import androidx.room.Room
import androidx.room.testing.MigrationTestHelper
import androidx.sqlite.db.SupportSQLiteOpenHelper
import androidx.sqlite.db.framework.FrameworkSQLiteOpenHelperFactory
import androidx.test.core.app.ApplicationProvider
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * On Windows host, Robolectric File.absolutePath uses '\\' while androidx.sqlite SupportSQLiteDriver
 * splits names on '/'. Overriding getDatabaseName() to return the exact absolute path requested keeps
 * SupportSQLiteDriver's identity check satisfied on Windows while still using real FrameworkSQLiteOpenHelper
 * (real SQLite on-disk file, real Room openDelegate/migrations — nothing mocked).
 */
private class WindowsCompatibleFrameworkOpenHelperFactory(
    private val delegateFactory: SupportSQLiteOpenHelper.Factory = FrameworkSQLiteOpenHelperFactory(),
) : SupportSQLiteOpenHelper.Factory {
    override fun create(configuration: SupportSQLiteOpenHelper.Configuration): SupportSQLiteOpenHelper {
        val realHelper = delegateFactory.create(configuration)
        val absoluteDbPath = configuration.context.getDatabasePath(configuration.name!!).absolutePath
        return object : SupportSQLiteOpenHelper {
            override val databaseName: String? get() = absoluteDbPath
            override fun setWriteAheadLoggingEnabled(enabled: Boolean) = realHelper.setWriteAheadLoggingEnabled(enabled)
            override val writableDatabase: androidx.sqlite.db.SupportSQLiteDatabase get() = realHelper.writableDatabase
            override val readableDatabase: androidx.sqlite.db.SupportSQLiteDatabase get() = realHelper.readableDatabase
            override fun close() = realHelper.close()
        }
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class RoomMigrationTest {
    @get:Rule
    val helper: MigrationTestHelper = MigrationTestHelper(
        InstrumentationRegistry.getInstrumentation(),
        CodeNaviDatabase::class.java,
        emptyList(),
        WindowsCompatibleFrameworkOpenHelperFactory(),
    )

    @Test
    fun migration1to2PreservesDraftAndCatalogRowsAndMatchesExportedV2IdentityHash() = runBlocking {
        val dbName = "migration-test-1-to-2.db"
        val v1Db = helper.createDatabase(dbName, 1)
        v1Db.execSQL(
            "INSERT INTO drafts (accountId, problemId, revisionId, sourceText, cursorPosition, baseVersion, updatedAtEpochMs) " +
                "VALUES ('account-A', 42, 'rev-42', 'print(\"hello draft\")', 9, 'rev-42', 123456)",
        )
        v1Db.execSQL(
            "INSERT INTO catalog_cache (accountId, problemId, title, mode, modeRaw, enumDegraded, difficulty, revisionId, bestStars, bookmarked, domainId, cachedAtEpochMs) " +
                "VALUES ('guest_public', 42, 'Bai 42', 'stdin_stdout', 'stdin_stdout', 0, 'easy', 'rev-42', NULL, 0, 'default', 123456)",
        )
        v1Db.close()

        // runMigrationsAndValidate validates migrated schema + identity hash against exported v2 schema JSON.
        val migrated = helper.runMigrationsAndValidate(dbName, 2, true, MIGRATION_1_2)
        migrated.use { sqlite ->
            val draftCursor = sqlite.query("SELECT accountId, sourceText, cursorPosition, selectionEnd FROM drafts WHERE problemId = 42")
            draftCursor.use { c ->
                assertTrue(c.moveToFirst())
                assertEquals("account-A", c.getString(0))
                assertEquals("print(\"hello draft\")", c.getString(1))
                assertEquals(9, c.getInt(2))
                assertEquals(-1, c.getInt(3))
            }

            val catalogCursor = sqlite.query("SELECT title, isStale FROM catalog_cache WHERE accountId = 'guest_public' AND problemId = 42")
            catalogCursor.use { c ->
                assertTrue(c.moveToFirst())
                assertEquals("Bai 42", c.getString(0))
                assertEquals(0, c.getInt(1))
            }
        }

        val context = ApplicationProvider.getApplicationContext<Application>()
        val targetContext = InstrumentationRegistry.getInstrumentation().targetContext
        val dbFile = targetContext.getDatabasePath(dbName)
        val roomDb = Room.databaseBuilder(context, CodeNaviDatabase::class.java, dbFile.absolutePath)
            .addMigrations(*ALL_MIGRATIONS)
            .allowMainThreadQueries()
            .build()
        try {
            val draft = roomDb.draftDao().getDraft("account-A", 42, "rev-42")
            assertEquals("print(\"hello draft\")", draft?.sourceText)
            assertEquals(9, draft?.cursorPosition)
            roomDb.draftDao().upsertDraft(
                DraftEntity(
                    accountId = "account-B",
                    problemId = 42,
                    revisionId = "rev-42",
                    sourceText = "B draft on v2",
                    cursorPosition = 3,
                    baseVersion = "rev-42",
                    updatedAtEpochMs = 999L,
                    selectionEnd = 3,
                ),
            )
            assertEquals("B draft on v2", roomDb.draftDao().getDraft("account-B", 42, "rev-42")?.sourceText)
            assertEquals("print(\"hello draft\")", roomDb.draftDao().getDraft("account-A", 42, "rev-42")?.sourceText)
        } finally {
            roomDb.close()
            context.deleteDatabase(dbFile.name)
        }
    }

    @Test
    fun migration2to3PreservesV2DraftsWithEmptyModeAndModeScopedRowsCoexist() = runBlocking {
        val dbName = "migration-test-2-to-3.db"
        val v2Db = helper.createDatabase(dbName, 2)
        v2Db.execSQL(
            "INSERT INTO drafts (accountId, problemId, revisionId, sourceText, cursorPosition, baseVersion, updatedAtEpochMs, selectionEnd) " +
                "VALUES ('account-A', 42, 'rev-42', 'legacy draft body', 7, 'rev-42', 123456, 4)",
        )
        v2Db.close()

        // Validates migrated schema + identity hash against exported v3 schema JSON.
        val migrated = helper.runMigrationsAndValidate(dbName, 3, true, MIGRATION_2_3)
        migrated.use { sqlite ->
            sqlite.query(
                "SELECT mode, sourceText, cursorPosition, selectionEnd, baseVersion, updatedAtEpochMs FROM drafts WHERE accountId = 'account-A' AND problemId = 42",
            ).use { c ->
                assertTrue(c.moveToFirst())
                assertEquals("", c.getString(0))
                assertEquals("legacy draft body", c.getString(1))
                assertEquals(7, c.getInt(2))
                assertEquals(4, c.getInt(3))
                assertEquals("rev-42", c.getString(4))
                assertEquals(123456L, c.getLong(5))
                assertEquals(1, c.count)
            }
        }

        val context = ApplicationProvider.getApplicationContext<Application>()
        val targetContext = InstrumentationRegistry.getInstrumentation().targetContext
        val dbFile = targetContext.getDatabasePath(dbName)
        val roomDb = Room.databaseBuilder(context, CodeNaviDatabase::class.java, dbFile.absolutePath)
            .addMigrations(*ALL_MIGRATIONS)
            .allowMainThreadQueries()
            .build()
        try {
            val legacy = roomDb.draftDao().getDraft("account-A", 42, "rev-42")
            assertEquals("legacy draft body", legacy?.sourceText)
            assertEquals("", legacy?.mode)

            roomDb.draftDao().upsertDraft(
                DraftEntity(
                    accountId = "account-A",
                    problemId = 42,
                    revisionId = "rev-42",
                    sourceText = "SELECT 1;",
                    cursorPosition = 9,
                    baseVersion = "rev-42",
                    updatedAtEpochMs = 222L,
                    selectionEnd = 9,
                    mode = "sql",
                ),
            )
            roomDb.draftDao().upsertDraft(
                DraftEntity(
                    accountId = "account-A",
                    problemId = 42,
                    revisionId = "rev-42",
                    sourceText = "def solve(): pass",
                    cursorPosition = 18,
                    baseVersion = "rev-42",
                    updatedAtEpochMs = 333L,
                    selectionEnd = 18,
                    mode = "algorithm",
                ),
            )

            assertEquals("legacy draft body", roomDb.draftDao().getDraft("account-A", 42, "rev-42")?.sourceText)
            assertEquals("SELECT 1;", roomDb.draftDao().getDraft("account-A", 42, "rev-42", "sql")?.sourceText)
            assertEquals("def solve(): pass", roomDb.draftDao().getDraft("account-A", 42, "rev-42", "algorithm")?.sourceText)
        } finally {
            roomDb.close()
            context.deleteDatabase(dbFile.name)
        }
    }
}
