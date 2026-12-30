package dev.codenavi.app.core.sync

import android.app.Application
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import java.util.UUID
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class DraftReceiptRoomRecoveryTest {

    private fun openRoom(dbFilePath: String): DraftRecoveryDatabase =
        Room.databaseBuilder(
            ApplicationProvider.getApplicationContext<Application>(),
            DraftRecoveryDatabase::class.java,
            dbFilePath,
        ).allowMainThreadQueries()
            .build()

    @Test
    fun roomOnDiskCloseReopenPreservesV2VerbatimRecoversSingleR1AndScopesAccounts() {
        val tempDir = java.io.File(System.getProperty("java.io.tmpdir"), "cn12-room-${UUID.randomUUID().toString().take(8)}")
            .apply { mkdirs() }
        val dbFile = java.io.File(tempDir, "tc12.db")
        val transport = InMemoryReceiptTransport()
        val journal = mutableListOf<String>()

        try {
            // --- Session 1: v1 submit -> server commits R1 but response lost; user edits v2 offline ---
            val db1 = openRoom(dbFile.absolutePath)
            val store1 = RoomDraftRecoveryStore(db1)
            val m1 = DraftReceiptSyncManager("user-A", store1, transport, clock = { 123_456_789L }, sharedJournal = journal)
            val v1Code = "print('bản v1 tiếng Việt 🤖')\r\n\u000B"
            val v2Code = "print('bản v2 sửa thêm 🚀✨')\r\n\u000B\t# dòng mới\r\n"

            m1.localSave(42, "rev-42", "python", v1Code, baseVersion = "rev-42")
            transport.dropNextResponseAfterCommit = true
            val dropResult = m1.submitCurrentDraftExplicitly(42, "rev-42", "python", userInitiated = true)
            assertTrue(dropResult is DraftSendResult.PendingUnknown)
            val op1 = (dropResult as DraftSendResult.PendingUnknown).operation
            assertEquals(0, store1.listReceipts("user-A").size)
            assertEquals(1, transport.totalReceiptCountOnServer)

            transport.offline = true
            val savedV2 = m1.localSave(42, "rev-42", "python", v2Code, baseVersion = "rev-42-v2")
            assertEquals(2L, savedV2.localVersion)
            assertEquals(1, db1.syncDraftDao().listForAccount("user-A").size)
            db1.close() // close Room DB completely

            // --- Session 2: brand-new Room instance reading the same on-disk SQLite file ---
            val db2 = openRoom(dbFile.absolutePath)
            val store2 = RoomDraftRecoveryStore(db2)
            val m2 = DraftReceiptSyncManager("user-A", store2, transport, clock = { 123_500_000L }, sharedJournal = journal)
            val key = DraftSyncKey("user-A", 42, "rev-42", "python")
            val restoredV2 = store2.getDraft(key)!!
            assertEquals(v2Code, restoredV2.code)
            assertEquals(v2Code.toByteArray(Charsets.UTF_8).toList(), restoredV2.code.toByteArray(Charsets.UTF_8).toList())
            assertEquals("rev-42-v2", restoredV2.baseVersion)
            assertEquals(0, restoredV2.currentVersionSubmissionCount)

            // Network returns: reconnect lookup recovers R1 once, never auto-submits v2.
            transport.offline = false
            val postsBeforeReconnect = transport.postSubmitCalls
            val summary = m2.onNetworkRestored()
            assertEquals(1, summary.recoveredReceipts)
            assertEquals(0, summary.autoSubmissionsPerformed)
            assertEquals(postsBeforeReconnect, transport.postSubmitCalls)
            assertEquals(0, m2.autoSubmitCount)
            assertEquals(1, store2.listReceipts("user-A").size)
            assertEquals("R-1", store2.listReceipts("user-A").single().receiptId)
            assertEquals(0, store2.getDraft(key)!!.currentVersionSubmissionCount)

            // Explicit user submit of v2 -> R2 with fresh opId and idempotencyKey.
            val sendV2 = m2.submitCurrentDraftExplicitly(42, "rev-42", "python", userInitiated = true) as DraftSendResult.Confirmed
            val r2 = sendV2.receipt
            assertNotEquals(op1.operationId, r2.operationId)
            assertNotEquals(op1.idempotencyKey, r2.idempotencyKey)
            assertEquals("R-2", r2.receiptId)
            db2.close()

            // --- Session 3: fresh Room instance verifies durable receipt rows and conflict rows on disk ---
            val db3 = openRoom(dbFile.absolutePath)
            val store3 = RoomDraftRecoveryStore(db3)
            val directReceipts = db3.syncReceiptDao().listForAccount("user-A")
            assertEquals(2, directReceipts.size)
            assertEquals(1, directReceipts.count { it.operationId == op1.operationId })
            assertEquals(1, directReceipts.count { it.operationId == r2.operationId })
            assertEquals(v1Code, directReceipts.single { it.operationId == op1.operationId }.codeSnapshot)
            assertEquals(v2Code, directReceipts.single { it.operationId == r2.operationId }.codeSnapshot)

            // Persist a baseVersion conflict in Room and verify both copies survive on a fresh Room reopen.
            val m3 = DraftReceiptSyncManager("user-A", store3, transport)
            val remotePrime = RemoteDraftCopy(key, "// remote V2 prime\n", 3L, baseVersion = "rev-42-v3-remote")
            val conflictRes = m3.applyRemoteDraftSnapshot(remotePrime, approvedRemoteSync = true)
            assertTrue(conflictRes is RemoteDraftApplyResult.ConflictKeptBoth)
            assertEquals("v2 local still not overwritten by conflict", v2Code, store3.getDraft(key)!!.code)
            db3.close()

            val db4 = openRoom(dbFile.absolutePath)
            val store4 = RoomDraftRecoveryStore(db4)
            assertEquals(1, store4.listConflicts("user-A").size)
            assertEquals("// remote V2 prime\n", store4.getConflict(key)!!.remoteDraft.code)
            assertEquals(v2Code, store4.getDraft(key)!!.code)

            // Account switch on the SAME Room database file: user-B sees 0 rows of user-A.
            val mB = DraftReceiptSyncManager("user-B", store4, transport)
            assertEquals(0, mB.draftsForCurrentAccount().size)
            assertEquals(0, mB.receiptsForCurrentAccount().size)
            assertEquals(0, mB.pendingForCurrentAccount().size)
            assertNull(store4.getDraft(key.copy(accountId = "user-B")))
            assertTrue(mB.receiptsForCurrentAccount().isEmpty())

            // Real SQLite integrity check on Room file.
            val cursor = db4.openHelper.writableDatabase.query("PRAGMA integrity_check")
            cursor.use { c ->
                assertTrue(c.moveToFirst())
                assertEquals("ok", c.getString(0))
            }
            assertFalse(journal.isEmpty())
            db4.close()
        } finally {
            tempDir.listFiles()?.forEach { it.delete() }
            tempDir.delete()
        }
    }
}
