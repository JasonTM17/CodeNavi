package dev.codenavi.app.core.persistence

import android.app.Application
import android.database.sqlite.SQLiteDatabase
import java.io.File
import java.io.FileOutputStream
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Child JVM worker launched via JUnitCore by RoomMigrationInterruptionAndSessionTest.
 *
 * In the normal Gradle suite run (codenavi.tc14.child.mode != 1) this test is a fast no-op pass (never skipped).
 * In child mode it opens the on-disk v1 SQLite DB in WAL mode, starts a transaction, runs partial uncommitted
 * migration DDL + DML, fsyncs a marker file, and blocks forever WITHOUT commit/endTransaction until the
 * parent JVM forcibly kills this OS process (Process.destroyForcibly / ProcessHandle.destroyForcibly).
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class MigrationKillChildWorkerTest {
    @Test
    fun childWorkerEntryPoint() {
        if (System.getProperty(CHILD_MODE_PROP) != "1") return

        val dbPath = System.getProperty(DB_PATH_PROP) ?: error("Missing db path")
        val markerPath = System.getProperty(MARKER_PATH_PROP) ?: error("Missing marker path")
        val sqlite = SQLiteDatabase.openDatabase(dbPath, null, SQLiteDatabase.OPEN_READWRITE)
        try {
            sqlite.rawQuery("PRAGMA journal_mode=WAL", null).use { it.moveToFirst() }
            sqlite.rawQuery("SELECT COUNT(*) FROM drafts", null).use { c ->
                assertEquals(200, if (c.moveToFirst()) c.getInt(0) else -1)
            }
            sqlite.beginTransactionNonExclusive()
            try {
                sqlite.execSQL("ALTER TABLE drafts ADD COLUMN migrationTag TEXT")
                sqlite.execSQL("UPDATE drafts SET migrationTag = 'UNCOMMITTED_HALF' WHERE problemId % 2 = 0")
                sqlite.execSQL("CREATE TABLE partial_ddl_table_must_not_survive (id INTEGER PRIMARY KEY)")

                val marker = File(markerPath)
                FileOutputStream(marker, false).use { out ->
                    out.write("MID_MIGRATION_UNCOMMITTED".toByteArray(Charsets.UTF_8))
                    out.fd.sync()
                }
                println("TC14_CHILD_MID_MIGRATION_READY")
                System.out.flush()

                // Never commit: parent kills this JVM with SIGKILL-equivalent (Process.destroyForcibly).
                while (true) {
                    Thread.sleep(500L)
                }
            } finally {
                if (sqlite.inTransaction()) sqlite.endTransaction()
            }
        } finally {
            sqlite.close()
        }
    }

    companion object {
        const val CHILD_MODE_PROP: String = "codenavi.tc14.child.mode"
        const val DB_PATH_PROP: String = "codenavi.tc14.db.path"
        const val MARKER_PATH_PROP: String = "codenavi.tc14.marker.path"
    }
}
