package dev.codenavi.app.core.persistence

import android.app.Application
import android.database.sqlite.SQLiteDatabase
import androidx.room.Room
import androidx.sqlite.db.SupportSQLiteDatabase
import androidx.test.core.app.ApplicationProvider
import dev.codenavi.app.core.database.ALL_MIGRATIONS
import dev.codenavi.app.core.database.CodeNaviDatabase
import dev.codenavi.app.core.database.DraftEntity
import dev.codenavi.app.core.database.MIGRATION_1_2
import dev.codenavi.app.core.network.ContractViolationException
import dev.codenavi.app.core.network.TokenBundle
import dev.codenavi.app.core.network.WireCodec
import dev.codenavi.app.core.session.CacheCleaner
import dev.codenavi.app.core.session.InMemoryTokenStore
import dev.codenavi.app.core.session.SessionAuthDecision
import dev.codenavi.app.core.session.SessionExpiryGuard
import dev.codenavi.app.core.session.SessionExpiryMetadata
import dev.codenavi.app.core.session.SessionExpiryMetadataStore
import dev.codenavi.app.core.session.SessionManager
import dev.codenavi.app.core.session.WorkCanceller
import dev.codenavi.app.core.sync.DraftRecoveryDatabase
import dev.codenavi.app.core.sync.DraftReceiptSyncManager
import dev.codenavi.app.core.sync.DraftSendResult
import dev.codenavi.app.core.sync.InMemoryReceiptTransport
import dev.codenavi.app.core.sync.RoomDraftRecoveryStore
import java.io.File
import java.net.URLClassLoader
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

private class InjectedMigrationFaultException(message: String) : RuntimeException(message)

private class RecordingTags : WorkCanceller {
    val tags = mutableListOf<String>()
    override fun cancelAllWorkByTag(tag: String) {
        tags.add(tag)
    }
}

private class RecordingCacheCleared : CacheCleaner {
    val accounts = mutableListOf<String>()
    override fun clearForAccount(accountId: String) {
        accounts.add(accountId)
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class RoomMigrationInterruptionAndSessionTest {
    private val nowMs = 1_800_000_000_000L

    /** Short temp dir outside Robolectric's long-named dataDir so Windows MAX_PATH never blocks native SQLite. */
    private fun shortTempDir(tag: String): File {
        val dir = File(System.getProperty("java.io.tmpdir"), "cn14-$tag-${UUID.randomUUID().toString().take(8)}")
        check(dir.mkdirs()) { "Could not create temp dir ${dir.absolutePath}" }
        return dir
    }

    private fun deleteTempDir(dir: File) {
        dir.listFiles()?.forEach { f ->
            if (f.isFile) f.delete() else deleteTempDir(f)
        }
        dir.delete()
    }

    private fun seedCodeNaviV1File(dbFile: File): List<List<String>> {
        dbFile.parentFile?.mkdirs()
        val sqlite = SQLiteDatabase.openDatabase(
            dbFile.absolutePath,
            null,
            SQLiteDatabase.OPEN_READWRITE or SQLiteDatabase.CREATE_IF_NECESSARY,
        )
        try {
            sqlite.execSQL(
                "CREATE TABLE IF NOT EXISTS catalog_cache (`accountId` TEXT NOT NULL, `problemId` INTEGER NOT NULL, " +
                    "`title` TEXT NOT NULL, `mode` TEXT NOT NULL, `modeRaw` TEXT NOT NULL, `enumDegraded` INTEGER NOT NULL, " +
                    "`difficulty` TEXT NOT NULL, `revisionId` TEXT NOT NULL, `bestStars` INTEGER, `bookmarked` INTEGER NOT NULL, " +
                    "`domainId` TEXT NOT NULL, `cachedAtEpochMs` INTEGER NOT NULL, PRIMARY KEY(`accountId`, `problemId`))",
            )
            sqlite.execSQL(
                "CREATE TABLE IF NOT EXISTS drafts (`accountId` TEXT NOT NULL, `problemId` INTEGER NOT NULL, " +
                    "`revisionId` TEXT NOT NULL, `sourceText` TEXT NOT NULL, `cursorPosition` INTEGER NOT NULL, " +
                    "`baseVersion` TEXT NOT NULL, `updatedAtEpochMs` INTEGER NOT NULL, " +
                    "PRIMARY KEY(`accountId`, `problemId`, `revisionId`))",
            )
            val accounts = listOf("account-A", "account-B", "account-C")
            sqlite.beginTransactionNonExclusive()
            try {
                for (i in 0 until 200) {
                    val accountId = accounts[i % accounts.size]
                    val problemId = 100 + (i % 25)
                    val revisionId = "rev-${i / 25}"
                    val code = "// nháp #$i tiếng Việt: ắ ộ ợ 🤖$i\r\nval s = \"$i\"\u000B\t// tab+VT\r\n"
                    sqlite.execSQL(
                        "INSERT INTO drafts (accountId, problemId, revisionId, sourceText, cursorPosition, baseVersion, updatedAtEpochMs) " +
                            "VALUES (?, ?, ?, ?, ?, ?, ?)",
                        arrayOf<Any>(accountId, problemId, revisionId, code, code.length - 2, "base-$revisionId", 1_700_000_000_000L + i),
                    )
                }
                sqlite.setTransactionSuccessful()
            } finally {
                sqlite.endTransaction()
            }
            sqlite.version = 1
        } finally {
            sqlite.close()
        }
        return readDraftRowsDirect(dbFile.absolutePath, "drafts")
    }

    private fun readDraftRowsDirect(dbPath: String, table: String): List<List<String>> {
        val sqlite = SQLiteDatabase.openDatabase(dbPath, null, SQLiteDatabase.OPEN_READWRITE)
        try {
            val rows = mutableListOf<List<String>>()
            sqlite.rawQuery(
                "SELECT accountId, problemId, revisionId, sourceText, cursorPosition, baseVersion, updatedAtEpochMs " +
                    "FROM $table ORDER BY accountId ASC, problemId ASC, revisionId ASC",
                null,
            ).use { c ->
                while (c.moveToNext()) {
                    rows.add(
                        listOf(
                            c.getString(0),
                            c.getLong(1).toString(),
                            c.getString(2),
                            c.getString(3),
                            c.getInt(4).toString(),
                            c.getString(5),
                            c.getLong(6).toString(),
                        ),
                    )
                }
            }
            return rows
        } finally {
            sqlite.close()
        }
    }

    private fun SupportSQLiteDatabase.readDraftRows(): List<List<String>> {
        val rows = mutableListOf<List<String>>()
        query(
            "SELECT accountId, problemId, revisionId, sourceText, cursorPosition, baseVersion, updatedAtEpochMs " +
                "FROM drafts ORDER BY accountId ASC, problemId ASC, revisionId ASC",
        ).use { c ->
            while (c.moveToNext()) {
                rows.add(
                    listOf(
                        c.getString(0),
                        c.getLong(1).toString(),
                        c.getString(2),
                        c.getString(3),
                        c.getInt(4).toString(),
                        c.getString(5),
                        c.getLong(6).toString(),
                    ),
                )
            }
        }
        return rows
    }

    private fun childProcessClasspathEntries(): List<String> {
        val entries = LinkedHashSet<String>()
        System.getProperty("java.class.path").orEmpty()
            .split(File.pathSeparator).filter { it.isNotBlank() }.forEach { entries.add(it) }
        var cl: ClassLoader? = javaClass.classLoader
        while (cl != null) {
            if (cl is URLClassLoader) {
                for (url in cl.urLs) {
                    if (url.protocol == "file") {
                        try {
                            entries.add(File(url.toURI()).absolutePath)
                        } catch (_: Exception) {
                            // ignore non-file URI
                        }
                    }
                }
            }
            cl = cl.parent
        }
        for (cls in listOf(MigrationKillChildWorkerTest::class.java, android.os.Build::class.java)) {
            val loc = cls.protectionDomain?.codeSource?.location
            if (loc != null && loc.protocol == "file") entries.add(File(loc.toURI()).absolutePath)
        }
        val existing = entries.filter { File(it).exists() }.distinct()
        assertTrue("Child classpath must not be empty", existing.isNotEmpty())
        // Best-effort explicit android-all-instrumented jar for SDK 34 from local Maven repository (Robolectric also resolves via its resolver).
        val m2Root = File(System.getProperty("maven.repo.local") ?: File(System.getProperty("user.home"), ".m2/repository").path)
        val aiDir = File(m2Root, "org/robolectric/android-all-instrumented")
        if (aiDir.isDirectory) {
            val jar = aiDir.listFiles()?.firstOrNull { it.isDirectory }?.listFiles()?.firstOrNull {
                it.isFile && it.name.startsWith("android-all-instrumented-") && it.name.endsWith(".jar") && !it.name.contains("sources")
            }
            if (jar != null) return existing + jar.absolutePath
        }
        return existing
    }

    private fun writeChildClasspathJar(target: File, entries: List<String>): File {
        val manifest = java.util.jar.Manifest()
        manifest.mainAttributes[java.util.jar.Attributes.Name.MANIFEST_VERSION] = "1.0"
        // File.toURI() percent-encodes spaces; JarOutputStream writes spec-compliant 72-byte continuations.
        manifest.mainAttributes[java.util.jar.Attributes.Name.CLASS_PATH] =
            entries.joinToString(" ") { File(it).toURI().toString() }
        java.util.jar.JarOutputStream(java.io.FileOutputStream(target), manifest).use { out ->
            out.putNextEntry(java.util.jar.JarEntry("codenavi-marker.txt"))
            out.write(ByteArray(0))
            out.closeEntry()
        }
        return target
    }

    @Test
    fun tc14ChildKillMidMigrationAndReopenDraftsMatchExpiredSessionBlocked() {
        val context = ApplicationProvider.getApplicationContext<Application>()
        val tempDir = shortTempDir("kill")
        val dbFile = File(tempDir, "cn.db")
        val dbPath = dbFile.absolutePath
        val markerFile = File(tempDir, "mid.marker")
        val sessionMetaFile = File(tempDir, "sess.properties")
        val classpathJar = File(tempDir, "cp.jar")

        val expectedRows = seedCodeNaviV1File(dbFile)
        assertEquals(200, expectedRows.size)
        val beforeChecksum = DraftIntegrityChecksum.compute(expectedRows)

        val metaStoreBefore = SessionExpiryMetadataStore(sessionMetaFile)
        metaStoreBefore.saveMetadata(SessionExpiryMetadata("account-A", nowMs - 60_000L, SessionExpiryMetadata.STATE_ACTIVE))
        metaStoreBefore.saveMetadata(SessionExpiryMetadata("account-B", nowMs + 3_600_000L, SessionExpiryMetadata.STATE_ACTIVE))
        metaStoreBefore.setActiveAccount("account-A")
        metaStoreBefore.close()

        val javaHome = File(System.getProperty("java.home") ?: error("java.home unset"))
        val javaBin = File(javaHome, "bin/java.exe").takeIf { it.isFile } ?: File(javaHome, "bin/java")
        writeChildClasspathJar(classpathJar, childProcessClasspathEntries())
        val args = mutableListOf(
            javaBin.absolutePath,
            "-Xmx1024m",
            "--enable-native-access=ALL-UNNAMED",
            "-Djava.awt.headless=true",
            "-D${MigrationKillChildWorkerTest.CHILD_MODE_PROP}=1",
            "-D${MigrationKillChildWorkerTest.DB_PATH_PROP}=$dbPath",
            "-D${MigrationKillChildWorkerTest.MARKER_PATH_PROP}=${markerFile.absolutePath}",
            "-Duser.dir=${System.getProperty("user.dir")}",
        )
        for (propName in System.getProperties().stringPropertyNames().filter { it.startsWith("robolectric.") }.sorted()) {
            args.add("-D$propName=${System.getProperty(propName)}")
        }
        args.addAll(listOf("-cp", classpathJar.absolutePath, "org.junit.runner.JUnitCore", MigrationKillChildWorkerTest::class.java.name))

        val proc = ProcessBuilder(args)
            .directory(File(System.getProperty("user.dir") ?: "."))
            .redirectErrorStream(true)
            .start()
        val childOutput = StringBuilder()
        val drainThread = Thread({
            try {
                proc.inputStream.bufferedReader(Charsets.UTF_8).use { reader ->
                    val buf = CharArray(1024)
                    while (true) {
                        val n = reader.read(buf)
                        if (n < 0) break
                        synchronized(childOutput) { childOutput.append(buf, 0, n) }
                    }
                }
            } catch (_: Exception) {
                // Stream closed when process killed.
            }
        }, "tc14-child-stdout-drain")
        drainThread.isDaemon = true
        drainThread.start()

        try {
            // Wait deterministically until child fsyncs its mid-transaction marker (no fixed sleep race).
            val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(120)
            while (true) {
                val ready = markerFile.isFile &&
                    runCatching { markerFile.readText(Charsets.UTF_8).contains("MID_MIGRATION_UNCOMMITTED") }.getOrDefault(false)
                if (ready) break
                if (!proc.isAlive) {
                    fail("Child JVM exited before mid-migration marker. Output:\n${synchronized(childOutput) { childOutput.toString() }}")
                }
                if (System.nanoTime() > deadline) {
                    fail("Timed out waiting for child mid-migration marker. Output:\n${synchronized(childOutput) { childOutput.toString() }}")
                }
                Thread.sleep(50L)
            }

            val walFile = File("$dbPath-wal")
            val journalFile = File("$dbPath-journal")
            assertTrue("Expected WAL or rollback journal on disk mid-migration", walFile.exists() || journalFile.exists())
            proc.destroyForcibly()
            assertTrue("Child process must terminate after destroyForcibly", proc.waitFor(20, TimeUnit.SECONDS))
            assertFalse("Child process handle must not be alive", proc.isAlive)
        } finally {
            if (proc.isAlive) {
                proc.destroyForcibly()
                proc.waitFor(15, TimeUnit.SECONDS)
            }
            runCatching { proc.outputStream.close() }
            runCatching { proc.errorStream.close() }
            drainThread.join(5_000L)
            assertFalse("Zero child processes alive in finally", proc.isAlive)
        }

        // --- Reopen: fresh Room RoomDatabase runs MIGRATION_1_2 (1->2) on the killed SQLite file ---
        val roomDb = Room.databaseBuilder(context, CodeNaviDatabase::class.java, dbPath)
            .addMigrations(*ALL_MIGRATIONS)
            .allowMainThreadQueries()
            .build()
        try {
            val sqlDb = roomDb.openHelper.writableDatabase
            sqlDb.query("PRAGMA integrity_check").use { c ->
                assertTrue(c.moveToFirst())
                assertEquals("ok", c.getString(0))
            }
            sqlDb.query("PRAGMA user_version").use { c ->
                assertTrue(c.moveToFirst())
                assertEquals("Database upgraded to version 3", 3, c.getInt(0))
            }
            sqlDb.query("PRAGMA table_info(drafts)").use { c ->
                val cols = mutableListOf<String>()
                while (c.moveToNext()) cols.add(c.getString(1))
                assertFalse("Partial migrationTag column from killed child must not survive", cols.contains("migrationTag"))
                assertTrue(cols.contains("selectionEnd"))
                assertTrue(cols.contains("mode"))
            }
            sqlDb.query("SELECT name FROM sqlite_master WHERE name = 'partial_ddl_table_must_not_survive'").use { c ->
                assertEquals("Uncommitted CREATE TABLE rolled back by SQLite recovery", 0, c.count)
            }
            val afterRows = sqlDb.readDraftRows()
            assertEquals("Draft count before == after (100%)", expectedRows.size, afterRows.size)
            assertEquals("SHA-256 checksum over every draft row matches 100%", beforeChecksum, DraftIntegrityChecksum.compute(afterRows))

            runBlocking {
                for (i in listOf(0, 7, 55, 128, 199)) {
                    val row = expectedRows[i]
                    val draft = roomDb.draftDao().getDraft(row[0], row[1].toInt(), row[2])
                    assertNotNull(draft)
                    assertEquals("Exact UTF-8 CRLF/VT/Unicode draft body survives kill+reopen", row[3], draft!!.sourceText)
                    assertEquals(row[4].toInt(), draft.cursorPosition)
                    assertEquals(row[5], draft.baseVersion)
                    assertEquals(-1, draft.selectionEnd)
                }
                roomDb.draftDao().upsertDraft(
                    DraftEntity("account-A", 999, "rev-post-recovery", "post recovery write 🤖", 5, "base", nowMs, 5),
                )
                assertEquals("post recovery write 🤖", roomDb.draftDao().getDraft("account-A", 999, "rev-post-recovery")?.sourceText)
            }
        } finally {
            roomDb.close()
        }

        // --- Reopen session guard from persisted metadata file: expired A never reused or auto-refreshed ---
        val tokenStore = InMemoryTokenStore()
        val metaStoreAfter = SessionExpiryMetadataStore(sessionMetaFile)
        runBlocking(Dispatchers.IO) {
            tokenStore.saveTokens("account-A", TokenBundle("expired-access-A", "expired-refresh-A"))
            tokenStore.saveTokens("account-B", TokenBundle("valid-access-B", "valid-refresh-B"))
            val guardA = SessionExpiryGuard(metaStoreAfter) { acc -> tokenStore.getTokens(acc) }

            val decisionA = guardA.authorizeActive(nowMs)
            assertTrue(decisionA is SessionAuthDecision.ReAuthRequired)
            assertEquals("SESSION_EXPIRED", (decisionA as SessionAuthDecision.ReAuthRequired).reasonCode)
            assertEquals("account-A", decisionA.accountId)

            // B's non-expired session is never leaked to A.
            val cross = guardA.authorizeForAccount("account-B", nowMs)
            assertTrue(cross is SessionAuthDecision.DeniedActiveAccountMismatch)

            var expiredTokenSentCount = 0
            val dispatched = guardA.performAuthenticatedRequest(nowMs) { _, token ->
                if (token == "expired-access-A") expiredTokenSentCount++
            }
            assertFalse(dispatched)
            assertEquals(0, guardA.authenticatedRequestExecutions)
            assertEquals("0 authenticated requests made with expired token", 0, expiredTokenSentCount)

            var autoRefreshNetworkCalls = 0
            val refreshed = guardA.refreshAutomatically(nowMs) { _ ->
                autoRefreshNetworkCalls++
                TokenBundle("should-never-happen", "should-never-happen")
            }
            assertFalse("Expired session must never be auto-refreshed after reopen", refreshed)
            assertEquals("0 refresh HTTP calls for expired session", 0, autoRefreshNetworkCalls)
            assertEquals(1, guardA.autoRefreshAttemptsBlocked)
            assertEquals("expired-access-A", tokenStore.getTokens("account-A")!!.accessToken)
        }

        metaStoreAfter.close()
        val metaStoreVerify = SessionExpiryMetadataStore(sessionMetaFile)
        assertEquals(SessionExpiryMetadata.STATE_EXPIRED_REQUIRES_REAUTH, metaStoreVerify.getMetadata("account-A")!!.state)
        assertEquals("account-A", metaStoreVerify.getActiveAccountId())

        // Explicit user switch to non-expired account B CAN use B's own healthy session.
        metaStoreVerify.setActiveAccount("account-B")
        val guardB = SessionExpiryGuard(metaStoreVerify) { acc -> tokenStore.getTokens(acc) }
        runBlocking(Dispatchers.IO) {
            assertEquals(
                SessionAuthDecision.Authorized("account-B", "valid-access-B"),
                guardB.authorizeActive(nowMs),
            )
        }
        metaStoreVerify.close()

        assertFalse("No leftover child process alive at test end", proc.isAlive)
        deleteTempDir(tempDir)
    }

    private fun seedDrillV1File(dbFile: File, rows: List<DrillDraftEntity>) {
        dbFile.parentFile?.mkdirs()
        val sqlite = SQLiteDatabase.openDatabase(
            dbFile.absolutePath,
            null,
            SQLiteDatabase.OPEN_READWRITE or SQLiteDatabase.CREATE_IF_NECESSARY,
        )
        try {
            sqlite.execSQL(
                "CREATE TABLE IF NOT EXISTS drill_drafts (" +
                    "accountId TEXT NOT NULL, problemId INTEGER NOT NULL, revisionId TEXT NOT NULL, " +
                    "sourceText TEXT NOT NULL, cursorPosition INTEGER NOT NULL, baseVersion TEXT NOT NULL, " +
                    "updatedAtEpochMs INTEGER NOT NULL, PRIMARY KEY(accountId, problemId, revisionId))",
            )
            sqlite.beginTransactionNonExclusive()
            try {
                for (r in rows) {
                    sqlite.execSQL(
                        "INSERT INTO drill_drafts (accountId, problemId, revisionId, sourceText, cursorPosition, baseVersion, updatedAtEpochMs) " +
                            "VALUES (?, ?, ?, ?, ?, ?, ?)",
                        arrayOf<Any>(r.accountId, r.problemId, r.revisionId, r.sourceText, r.cursorPosition, r.baseVersion, r.updatedAtEpochMs),
                    )
                }
                sqlite.setTransactionSuccessful()
            } finally {
                sqlite.endTransaction()
            }
            sqlite.version = 1
        } finally {
            sqlite.close()
        }
    }

    @Test
    fun roomDrillMigrationFaultMidTransactionRollsBackAtomicallyAndRetrySucceeds() {
        val context = ApplicationProvider.getApplicationContext<Application>()
        val tempDir = shortTempDir("drill")
        val dbFile = File(tempDir, "d.db")
        val dbPath = dbFile.absolutePath

        val seeded = (0 until 200).map { i ->
            DrillDraftEntity(
                accountId = "acct-${i % 4}",
                problemId = 300 + (i % 50),
                revisionId = "rev-d-${i / 50}",
                sourceText = "// drill $i CRLF\r\nUnicode ệ🤖\u000B",
                cursorPosition = 5 + i,
                baseVersion = "base-d",
                updatedAtEpochMs = 555_000L + i,
            )
        }
        seedDrillV1File(dbFile, seeded)
        val beforeRows = readDraftRowsDirect(dbPath, "drill_drafts")
        assertEquals(200, beforeRows.size)
        val checksumBefore = DraftIntegrityChecksum.compute(beforeRows)

        // Fault-inject after uncommitted ALTER + half backfill inside Room's migration transaction.
        val faultyMigration = buildDrillMigration1To2 { checkpoint ->
            if (checkpoint == "after_first_half_backfill") {
                throw InjectedMigrationFaultException("Injected crash mid-migration after partial backfill")
            }
        }
        val faultyRoom = Room.databaseBuilder(context, MigrationDrillDatabase::class.java, dbPath)
            .addMigrations(faultyMigration)
            .allowMainThreadQueries()
            .build()
        try {
            try {
                faultyRoom.drillDraftDao().count()
                fail("Faulty migration must throw")
            } catch (e: Throwable) {
                val found = generateSequence(e) { it.cause }.any { it is InjectedMigrationFaultException }
                assertTrue("Expected InjectedMigrationFaultException in cause chain, got $e", found)
            }
        } finally {
            faultyRoom.close()
        }

        // Verify user_version rolled back to 1 and partial DDL/columns did not survive.
        SQLiteDatabase.openDatabase(dbPath, null, SQLiteDatabase.OPEN_READWRITE).use { raw ->
            assertEquals(1, raw.version)
            raw.rawQuery("PRAGMA table_info(drill_drafts)", null).use { c ->
                val cols = mutableListOf<String>()
                while (c.moveToNext()) cols.add(c.getString(1))
                assertFalse(cols.contains("migrationNote"))
            }
        }

        // Reopen with clean migration: 100% drafts intact, checksum identical, migrationNote backfilled, integrity ok.
        val cleanRoom = Room.databaseBuilder(context, MigrationDrillDatabase::class.java, dbPath)
            .addMigrations(DRILL_MIGRATION_1_2)
            .allowMainThreadQueries()
            .build()
        try {
            val rowsAfter = cleanRoom.drillDraftDao().listAll()
            assertEquals(200, rowsAfter.size)
            assertTrue(rowsAfter.all { it.migrationNote.startsWith("mig:") })
            val afterV1Cols = rowsAfter.map {
                listOf(it.accountId, it.problemId.toString(), it.revisionId, it.sourceText, it.cursorPosition.toString(), it.baseVersion, it.updatedAtEpochMs.toString())
            }
            assertEquals(checksumBefore, DraftIntegrityChecksum.compute(afterV1Cols))
            cleanRoom.openHelper.writableDatabase.query("PRAGMA integrity_check").use { c ->
                assertTrue(c.moveToFirst())
                assertEquals("ok", c.getString(0))
            }
        } finally {
            cleanRoom.close()
        }

        // Fresh v2 install (supported version 2 directly, no migration) also works.
        val freshFile = File(tempDir, "fresh.db")
        val freshRoom = Room.databaseBuilder(context, MigrationDrillDatabase::class.java, freshFile.absolutePath)
            .allowMainThreadQueries()
            .build()
        try {
            assertEquals(0, freshRoom.drillDraftDao().count())
            freshRoom.drillDraftDao().putAll(seeded.take(3).map { it.copy(migrationNote = "fresh") })
            assertEquals(3, freshRoom.drillDraftDao().count())
        } finally {
            freshRoom.close()
        }
        deleteTempDir(tempDir)
    }

    @Test
    fun logoutOfflineAndApiContractCompatibilityAllVerifiedInDeliverable() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Application>()
        val db = Room.inMemoryDatabaseBuilder(context, DraftRecoveryDatabase::class.java)
            .allowMainThreadQueries()
            .build()
        val tokenStore = InMemoryTokenStore()
        val workCanceller = RecordingTags()
        val cacheCleaner = RecordingCacheCleared()
        val sessionManager = SessionManager(
            apiClient = dev.codenavi.app.core.testing.FakeApiClient(),
            tokenStore = tokenStore,
            workCanceller = workCanceller,
            cacheCleaner = cacheCleaner,
        )

        try {
            sessionManager.login("user-A", tokens = TokenBundle("tok-A-1", "rt-A-1"))
            val genA = sessionManager.currentGeneration
            val store = RoomDraftRecoveryStore(db)
            val managerA = DraftReceiptSyncManager("user-A", store, InMemoryReceiptTransport().apply { offline = true })
            managerA.localSave(77, "rev-77", "python", "draft offline của A", baseVersion = "b77")
            assertEquals(1, managerA.draftsForCurrentAccount().size)

            sessionManager.logout()
            assertFalse(sessionManager.isSessionScopeActive(genA))
            assertNull(sessionManager.currentSession)
            assertNull(tokenStore.getTokens("user-A"))
            assertTrue(workCanceller.tags.contains("user-A"))
            assertTrue(workCanceller.tags.none { '@' in it })
            assertTrue(cacheCleaner.accounts.contains("user-A"))

            sessionManager.login("user-B", tokens = TokenBundle("tok-B-1", "rt-B-1"))
            val transportB = InMemoryReceiptTransport().apply { offline = true }
            val managerB = DraftReceiptSyncManager("user-B", store, transportB)
            assertEquals(0, managerB.draftsForCurrentAccount().size)
            assertEquals(0, managerB.receiptsForCurrentAccount().size)
            assertEquals(0, managerB.pendingForCurrentAccount().size)

            managerB.localSave(78, "rev-78", "cpp", "int main() {\r\n return 0;\u000B\r\n}\r\n", baseVersion = "b78")
            assertEquals(0, transportB.postSubmitCalls)
            transportB.offline = false
            val restoreB = managerB.onNetworkRestored()
            assertEquals(0, restoreB.postCallsDuringRestore)
            assertEquals(0, managerB.autoSubmitCount)

            val sentB = managerB.submitCurrentDraftExplicitly(78, "rev-78", "cpp", userInitiated = true)
            assertTrue(sentB is DraftSendResult.Confirmed)
            val receiptB = (sentB as DraftSendResult.Confirmed).receipt
            assertEquals("int main() {\r\n return 0;\u000B\r\n}\r\n", receiptB.codeSnapshot)

            val body = buildJsonObject {
                put("problemId", 78)
                put("revisionId", "rev-78")
                put("runtimeId", "cpp")
                put("source", receiptB.codeSnapshot)
                put("idempotencyKey", receiptB.idempotencyKey)
            }
            val parsed = WireCodec.parseSubmissionRequest(body)
            assertEquals(78, parsed.problemId)
            assertEquals("cpp", parsed.runtimeId)
            assertEquals(receiptB.codeSnapshot, parsed.source)
            assertEquals(receiptB.idempotencyKey, parsed.idempotencyKey)
            assertEquals(body, WireCodec.submissionRequestToBody(parsed))

            val extraFieldErr = try {
                WireCodec.parseSubmissionRequest(buildJsonObject {
                    put("problemId", 78)
                    put("revisionId", "rev-78")
                    put("runtimeId", "cpp")
                    put("source", "int x=1;")
                    put("idempotencyKey", receiptB.idempotencyKey)
                    put("receiptToken", "unexpected-p3-field")
                })
                null
            } catch (e: ContractViolationException) {
                e
            }
            assertNotNull(extraFieldErr)
            assertEquals("UNEXPECTED_FIELD", extraFieldErr!!.errorCode)

            val badRuntimeErr = try {
                WireCodec.parseSubmissionRequest(buildJsonObject {
                    put("problemId", 78)
                    put("revisionId", "rev-78")
                    put("runtimeId", "c")
                    put("source", "int x=1;")
                    put("idempotencyKey", receiptB.idempotencyKey)
                })
                null
            } catch (e: ContractViolationException) {
                e
            }
            assertNotNull(badRuntimeErr)
            assertEquals("UNKNOWN_RUNTIME", badRuntimeErr!!.errorCode)
        } finally {
            db.close()
        }
    }
}
