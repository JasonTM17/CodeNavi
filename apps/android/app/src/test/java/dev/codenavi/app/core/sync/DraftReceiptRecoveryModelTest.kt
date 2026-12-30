package dev.codenavi.app.core.sync

import java.io.File
import java.nio.file.Files
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class DraftReceiptRecoveryModelTest {
    private fun tempStoreFile(name: String): File {
        val dir = Files.createTempDirectory("tc12-model-$name-").toFile()
        dir.deleteOnExit()
        val f = File(dir, "draft-sync-store.json")
        f.deleteOnExit()
        return f
    }

    private val v1Code = "fun solve(n: Int): Int {\r\n    // tiếng Việt dấu đủ: ắ ộ ươ 🤖\u000B\r\n    return n + 1\r\n}\r\n"
    private val v2Code = "fun solve(n: Int): Int {\r\n    // sửa tiếp sau mất kết nối 🤖🚀 x\u000B\u000Cy\r\n    return n * 2\r\n}\r\n"

    private fun newManager(
        store: DraftSyncStore,
        transport: InMemoryReceiptTransport,
        accountId: String = "user-A",
        journal: MutableList<String>? = null,
    ) = DraftReceiptSyncManager(accountId, store, transport, clock = { 1_700_000_000_000L }, sharedJournal = journal)

    @Test
    fun tc12ClientReceivedR1ThenConnectionCutBeforeAckFlowCompletesCleanly() {
        val file = tempStoreFile("recv-cut")
        val transport = InMemoryReceiptTransport()
        val journal = mutableListOf<String>()
        val store1 = FileBackedDraftSyncStore(file)
        val m1 = newManager(store1, transport, journal = journal)

        m1.localSave(problemId = 42, revisionId = "rev-1", runtimeId = "python", code = v1Code, baseVersion = "base-1")
        val r1 = m1.submitCurrentDraftExplicitly(42, "rev-1", "python", userInitiated = true) as DraftSendResult.Confirmed
        assertEquals("R-1", r1.receipt.receiptId)
        val o1 = r1.receipt.operationId
        val ik1 = r1.receipt.idempotencyKey

        // Connection cuts right after client received R1, before user proceeds to edit/ack UI flow.
        transport.offline = true
        m1.localSave(problemId = 42, revisionId = "rev-1", runtimeId = "python", code = v2Code, baseVersion = "base-2")
        assertEquals(0, transport.postSubmitCalls - 1)

        // Reopen app from persisted file: fresh store + fresh manager, old handle closed.
        store1.close()
        try {
            store1.listReceipts("user-A")
            fail("Closed file store handle must reject access")
        } catch (_: IllegalStateException) {
            // expected
        }
        val store2 = FileBackedDraftSyncStore(file)
        val m2 = newManager(store2, transport, journal = journal)

        val restoredV2 = store2.getDraft(DraftSyncKey("user-A", 42, "rev-1", "python"))!!
        assertEquals(v2Code, restoredV2.code)
        assertEquals("CRLF + VT + Unicode preserved verbatim after reopen", v2Code.toByteArray(Charsets.UTF_8).toList(), restoredV2.code.toByteArray(Charsets.UTF_8).toList())
        assertEquals(2L, restoredV2.localVersion)
        assertEquals("base-2", restoredV2.baseVersion)
        assertEquals(0, restoredV2.currentVersionSubmissionCount)
        assertEquals(1, m2.receiptsForCurrentAccount().size)
        assertEquals("R-1", m2.receiptsForCurrentAccount().single().receiptId)

        transport.offline = false
        val summary = m2.onNetworkRestored()
        assertEquals(0, summary.postCallsDuringRestore)
        assertEquals(0, m2.autoSubmitCount)
        assertEquals(1, transport.quotaConsumed)
        assertEquals(0, store2.getDraft(restoredV2.key)!!.currentVersionSubmissionCount)

        val r2Result = m2.submitCurrentDraftExplicitly(42, "rev-1", "python", userInitiated = true) as DraftSendResult.Confirmed
        val r2 = r2Result.receipt
        assertNotEquals(o1, r2.operationId)
        assertNotEquals(ik1, r2.idempotencyKey)
        assertEquals("R-2", r2.receiptId)
        assertEquals(v2Code, r2.codeSnapshot)

        val receipts = store2.listReceipts("user-A")
        assertEquals(2, receipts.size)
        assertEquals(1, receipts.count { it.operationId == o1 })
        assertEquals(1, receipts.count { it.operationId == r2.operationId })
        val persistedR1 = receipts.first { it.receiptId == "R-1" }
        assertEquals("v1 immutable snapshot not mutated by v2", v1Code, persistedR1.codeSnapshot)
        assertEquals(ik1, persistedR1.idempotencyKey)
        assertEquals(2, transport.totalReceiptCountOnServer)
        assertEquals(2, transport.quotaConsumed)
        assertTrue(journal.contains("NETWORK_RESTORED:autoSubmitCount=0:posts=0"))
        store2.close()
    }

    @Test
    fun tc12ServerCommittedButResponseLostThenReconnectRecoversR1OnceAndNeverAutoSubmitsV2() {
        val file = tempStoreFile("lost-resp")
        val transport = InMemoryReceiptTransport()
        val journal = mutableListOf<String>()
        val store1 = FileBackedDraftSyncStore(file)
        val m1 = newManager(store1, transport, journal = journal)

        m1.localSave(101, "rev-101", "python", v1Code, baseVersion = "base-1")
        transport.dropNextResponseAfterCommit = true
        val firstAttempt = m1.submitCurrentDraftExplicitly(101, "rev-101", "python", userInitiated = true)
        assertTrue(firstAttempt is DraftSendResult.PendingUnknown)
        val pendingAfterDrop = (firstAttempt as DraftSendResult.PendingUnknown).operation
        val o1 = pendingAfterDrop.operationId
        val ik1 = pendingAfterDrop.idempotencyKey
        assertEquals(1, transport.postSubmitCalls)
        assertEquals(1, transport.quotaConsumed)
        assertEquals(1, transport.totalReceiptCountOnServer)
        assertEquals(0, store1.listReceipts("user-A").size)
        assertEquals(PendingOpStatus.IN_FLIGHT_UNKNOWN, store1.getPending("user-A", o1)!!.status)

        // User edits v2 offline (code includes CRLF, VT, combining Vietnamese and emoji).
        assertTrue(transport.offline)
        m1.localSave(101, "rev-101", "python", v2Code, baseVersion = "base-2")
        store1.close()

        // App "reopens": fresh store from disk, fresh manager, shared persistent journal log file list.
        val store2 = FileBackedDraftSyncStore(file)
        val m2 = newManager(store2, transport, journal = journal)
        val key = DraftSyncKey("user-A", 101, "rev-101", "python")
        val v2 = store2.getDraft(key)!!
        assertEquals(v2Code, v2.code)
        assertEquals(2L, v2.localVersion)
        assertEquals(0, v2.currentVersionSubmissionCount)
        assertEquals("Client had not yet persisted R1 before reopen", 0, m2.receiptsForCurrentAccount().size)
        assertEquals(0, m2.autoSubmitCount)

        // Reconnect: must ONLY lookup pending O1 and recover R1, NEVER auto-submit v2.
        transport.offline = false
        val reconnect1 = m2.onNetworkRestored()
        assertFalse(reconnect1.stillOffline)
        assertEquals(1, reconnect1.recoveredReceipts)
        assertEquals(0, reconnect1.autoSubmissionsPerformed)
        assertEquals(0, reconnect1.postCallsDuringRestore)
        assertEquals(1, transport.postSubmitCalls)
        assertEquals(0, m2.autoSubmitCount)
        assertEquals(1, store2.listReceipts("user-A").count { it.operationId == o1 })
        assertEquals(1, store2.listReceipts("user-A").count { it.localVersion == 1L })
        assertEquals("R-1", store2.listReceipts("user-A").single().receiptId)
        assertEquals(0, store2.getDraft(key)!!.currentVersionSubmissionCount)
        assertEquals(PendingOpStatus.RESOLVED_RECEIPT, store2.getPending("user-A", o1)!!.status)

        // Repeated reconnect callbacks / duplicate ack deliveries remain idempotent.
        repeat(3) { m2.onNetworkRestored() }
        assertEquals(1, store2.listReceipts("user-A").count { it.receiptId == "R-1" })
        assertEquals(1, transport.quotaConsumed)
        assertEquals(0, store2.getDraft(key)!!.currentVersionSubmissionCount)

        // Explicit user submit of v2 -> fresh opId O2 != O1, fresh idempotencyKey != IK1, lookup precedes POST.
        val sendResult = m2.submitCurrentDraftExplicitly(101, "rev-101", "python", userInitiated = true)
        assertTrue(sendResult is DraftSendResult.Confirmed)
        val r2 = (sendResult as DraftSendResult.Confirmed).receipt
        assertEquals("R-2", r2.receiptId)
        assertNotEquals(o1, r2.operationId)
        assertNotEquals(ik1, r2.idempotencyKey)
        val o2LookupIdx = transport.eventLog.indexOfLast { it == "LOOKUP_OP:user-A:${r2.operationId}" }
        val o2PostIdx = transport.eventLog.indexOf("POST_SUBMIT:${r2.operationId}")
        assertTrue("Lookup for O2 must occur before POST for O2", o2LookupIdx >= 0 && o2LookupIdx < o2PostIdx)

        assertEquals(2, transport.postSubmitCalls)
        assertEquals(2, transport.quotaConsumed)
        assertEquals(2, transport.totalReceiptCountOnServer)
        val finalReceipts = store2.listReceipts("user-A")
        assertEquals(2, finalReceipts.size)
        assertEquals(1, finalReceipts.count { it.operationId == o1 })
        assertEquals(1, finalReceipts.count { it.operationId == r2.operationId })
        val r1After = finalReceipts.single { it.receiptId == "R-1" }
        assertEquals("Server receipt R1 snapshot remains immutable v1 code", v1Code, r1After.codeSnapshot)
        assertEquals(v1Code, transport.receiptsOnServerForAccount("user-A").single { it.receiptId == "R-1" }.codeSnapshot)
        assertEquals(v2Code, r2.codeSnapshot)
        assertEquals(1, store2.getDraft(key)!!.currentVersionSubmissionCount)
        store2.close()
    }

    @Test
    fun lookupBeforeSendDeduplicatesOpAndFingerprintAnd409PreservesOriginal() {
        val transport = InMemoryReceiptTransport()
        val store = InMemoryDraftSyncStore()
        val m = newManager(store, transport)
        m.localSave(55, "rev-55", "python", v1Code, baseVersion = "b1")

        transport.dropNextResponseAfterCommit = true
        val dropped = m.submitCurrentDraftExplicitly(55, "rev-55", "python", userInitiated = true) as DraftSendResult.PendingUnknown
        val o1 = dropped.operation.operationId
        val postsAfterDrop = transport.postSubmitCalls
        transport.offline = false

        // Explicit retry of same pending operation: lookup hits server receipt before POST -> 0 new POSTs.
        val retried = m.sendPendingExplicit("user-A", o1, userInitiated = true) as DraftSendResult.Confirmed
        assertTrue(retried.recoveredByLookup)
        assertEquals(postsAfterDrop, transport.postSubmitCalls)
        assertEquals(1, transport.quotaConsumed)
        assertEquals(1, store.listReceipts("user-A").size)

        // Explicit duplicate submit of same payload fingerprint (new opId): fingerprint lookup dedupes without POST.
        val sameFpAgain = m.submitCurrentDraftExplicitly(55, "rev-55", "python", userInitiated = true) as DraftSendResult.Confirmed
        assertTrue(sameFpAgain.recoveredByLookup)
        assertEquals("R-1", sameFpAgain.receipt.receiptId)
        assertEquals(postsAfterDrop, transport.postSubmitCalls)
        assertEquals(1, transport.jobsCreated)
        assertEquals(1, transport.quotaConsumed)
        assertEquals(1, store.listReceipts("user-A").size)

        // Server defense-in-depth on direct POST with new opId + identical payload fingerprint: 0 extra quota/job.
        val key = DraftSyncKey("user-A", 55, "rev-55", "python")
        val directDuplicatePost = transport.submit(
            SubmitEnvelope(
                accountId = "user-A",
                operationId = "opDirectNewIdem000000000000000001",
                idempotencyKey = "ikDirectNewKey0000000000000000001",
                key = key,
                localVersion = 1L,
                baseVersion = "b1",
                codeSnapshot = v1Code,
                payloadFingerprint = draftPayloadFingerprint(key, v1Code),
            ),
        ) as TransportResponse.Ok
        assertTrue(directDuplicatePost.dedupedByFingerprint)
        assertEquals("R-1", directDuplicatePost.receipt.receiptId)
        assertEquals(1, transport.jobsCreated)
        assertEquals(1, transport.quotaConsumed)
        assertEquals(1, transport.totalReceiptCountOnServer)

        // Same opId O1 with DIFFERENT content fingerprint -> HTTP 409, original receipt intact.
        val otherCode = "print('totally different payload')\n"
        val conflictResponse = transport.submit(
            SubmitEnvelope(
                accountId = "user-A",
                operationId = o1,
                idempotencyKey = dropped.operation.idempotencyKey,
                key = key,
                localVersion = 1L,
                baseVersion = "b1",
                codeSnapshot = otherCode,
                payloadFingerprint = draftPayloadFingerprint(key, otherCode),
            ),
        )
        assertTrue(conflictResponse is TransportResponse.HttpConflict)
        val conflict = conflictResponse as TransportResponse.HttpConflict
        assertEquals(409, conflict.statusCode)
        assertEquals("OPERATION_PAYLOAD_MISMATCH", conflict.code)
        assertEquals(v1Code, conflict.existingReceipt.codeSnapshot)
        assertEquals(v1Code, transport.receiptsOnServerForAccount("user-A").single().codeSnapshot)
        assertEquals(1, transport.quotaConsumed)
        assertEquals(1, transport.totalReceiptCountOnServer)

        // Force lookup race (lookup misses, concurrent writer committed same opId with different content before POST)
        // to exercise manager's HttpConflict branch end-to-end.
        val raceServer = object : InMemoryReceiptTransport() {
            override fun lookupByOperationId(accountId: String, operationId: String): LookupOutcome = LookupOutcome.NotFound
            override fun lookupByFingerprint(accountId: String, fingerprint: String): LookupOutcome = LookupOutcome.NotFound
        }
        // Seed original op O-race on raceServer with original content.
        val origEnv = SubmitEnvelope(
            accountId = "user-A",
            operationId = "opRaceConflictOriginal000000000001",
            idempotencyKey = "ikRaceConflictOriginal00000000001",
            key = key,
            localVersion = 1L,
            baseVersion = "b1",
            codeSnapshot = v1Code,
            payloadFingerprint = draftPayloadFingerprint(key, v1Code),
        )
        val seeded = raceServer.submit(origEnv) as TransportResponse.Ok
        assertEquals(1, raceServer.quotaConsumed)
        val raceStore = InMemoryDraftSyncStore()
        raceStore.putPending(
            PendingReceiptOperation(
                operationId = origEnv.operationId,
                idempotencyKey = origEnv.idempotencyKey,
                accountId = "user-A",
                key = key,
                localVersion = 1L,
                baseVersion = "b1",
                codeSnapshot = otherCode, // local pending payload diverged for same opId
                payloadFingerprint = draftPayloadFingerprint(key, otherCode),
                status = PendingOpStatus.IN_FLIGHT_UNKNOWN,
                createdAtEpochMs = 1L,
            ),
        )
        val raceManager = DraftReceiptSyncManager("user-A", raceStore, raceServer)
        val outcome = raceManager.sendPendingExplicit("user-A", origEnv.operationId, userInitiated = true)
        assertTrue(outcome is DraftSendResult.Conflict409)
        assertEquals("OPERATION_PAYLOAD_MISMATCH", (outcome as DraftSendResult.Conflict409).code)
        assertEquals(v1Code, outcome.existingReceipt.codeSnapshot)
        assertEquals(1, raceStore.listReceipts("user-A").size)
        assertEquals(v1Code, raceStore.listReceipts("user-A").single().codeSnapshot)
        assertEquals(1, raceServer.quotaConsumed)
        assertNotNull(seeded)

        // Non-explicit calls never touch network.
        val postsBefore = transport.postSubmitCalls
        assertEquals(DraftSendResult.RejectedNoUserIntent, m.sendPendingExplicit("user-A", o1, userInitiated = false))
        assertEquals(DraftSendResult.RejectedNoUserIntent, m.submitCurrentDraftExplicitly(55, "rev-55", "python", userInitiated = false))
        assertEquals(postsBefore, transport.postSubmitCalls)
    }

    @Test
    fun offlineLocalSaveMakesZeroNetworkCallsAndNetworkReconnectNeverAutoSubmits() {
        val transport = InMemoryReceiptTransport().apply { offline = true }
        val store = InMemoryDraftSyncStore()
        val m = newManager(store, transport)

        m.localSave(7, "rev-7", "cpp", "int a = 1;\r\n")
        m.localSave(7, "rev-7", "cpp", "int a = 2;\r\n")
        m.localSave(7, "rev-7", "cpp", "int a = 3;\r\n")
        assertEquals(0, transport.postSubmitCalls)
        assertEquals(0, transport.lookupByOperationCalls)
        assertEquals(0, transport.lookupByFingerprintCalls)

        val reconnectOffline = m.onNetworkRestored()
        assertTrue(reconnectOffline.stillOffline)
        assertEquals(0, transport.postSubmitCalls)

        // Network returns without explicit user action: nothing is auto-submitted.
        transport.offline = false
        val restored = m.onNetworkRestored()
        assertEquals(0, restored.postCallsDuringRestore)
        assertEquals(0, restored.autoSubmissionsPerformed)
        assertEquals(0, m.autoSubmitCount)
        assertEquals(0, transport.postSubmitCalls)
        assertEquals(0, store.listReceipts("user-A").size)
        val key = DraftSyncKey("user-A", 7, "rev-7", "cpp")
        assertEquals(3L, store.getDraft(key)!!.localVersion)
        assertEquals("int a = 3;\r\n", store.getDraft(key)!!.code)
    }

    @Test
    fun baseVersionMismatchConflictKeepsBothLocalAndServerIndependentlyWithoutAutoMerge() {
        val file = tempStoreFile("conflict")
        val transport = InMemoryReceiptTransport()
        val store1 = FileBackedDraftSyncStore(file)
        val m1 = newManager(store1, transport)
        m1.localSave(88, "rev-88", "java", "class LocalV1 {}\n", baseVersion = "base-1")
        val localV2Code = "// LOCAL_V2_ONLY\r\nclass LocalV2 { int x = 1; }\u000B"
        m1.localSave(88, "rev-88", "java", localV2Code, baseVersion = "base-1")

        val remoteV2PrimeCode = "// SERVER_V2_PRIME_ONLY\npublic class ServerV2Prime {}"
        val remote = RemoteDraftCopy(
            key = DraftSyncKey("user-A", 88, "rev-88", "java"),
            code = remoteV2PrimeCode,
            version = 2L,
            baseVersion = "base-2",
        )

        val localOnly = m1.applyRemoteDraftSnapshot(remote, approvedRemoteSync = false)
        assertTrue(localOnly is RemoteDraftApplyResult.KeptLocalOnly)
        assertEquals(localV2Code, m1.draftsForCurrentAccount().single().code)

        val approvedConflict = m1.applyRemoteDraftSnapshot(remote, approvedRemoteSync = true)
        assertTrue(approvedConflict is RemoteDraftApplyResult.ConflictKeptBoth)
        val conflict = (approvedConflict as RemoteDraftApplyResult.ConflictKeptBoth).conflict
        assertEquals(localV2Code, conflict.localDraft.code)
        assertEquals(remoteV2PrimeCode, conflict.remoteDraft.code)
        assertFalse("No silent merge into local draft", conflict.localDraft.code.contains("SERVER_V2_PRIME_ONLY"))
        assertFalse("No silent merge into remote copy", conflict.remoteDraft.code.contains("LOCAL_V2_ONLY"))

        store1.close()
        val store2 = FileBackedDraftSyncStore(file)
        val key = DraftSyncKey("user-A", 88, "rev-88", "java")
        assertEquals("Local draft in main store remains verbatim after reopen", localV2Code, store2.getDraft(key)!!.code)
        assertEquals(1, store2.listConflicts("user-A").size)
        assertEquals(localV2Code, store2.getConflict(key)!!.localDraft.code)
        assertEquals(remoteV2PrimeCode, store2.getConflict(key)!!.remoteDraft.code)
        store2.close()
    }

    @Test
    fun accountSwitchIsolatesDraftsPendingOpsAndReceipts() {
        val file = tempStoreFile("accounts")
        val transport = InMemoryReceiptTransport()
        val storeA = FileBackedDraftSyncStore(file)
        val mA = newManager(storeA, transport, accountId = "user-A")
        mA.localSave(9, "rev-9", "python", "secret draft of A", baseVersion = "b9")
        val aSubmit = mA.submitCurrentDraftExplicitly(9, "rev-9", "python", userInitiated = true) as DraftSendResult.Confirmed
        storeA.close()

        val storeB = FileBackedDraftSyncStore(file)
        val mB = newManager(storeB, transport, accountId = "user-B")
        assertEquals("B sees 0 drafts of A", 0, mB.draftsForCurrentAccount().size)
        assertEquals("B sees 0 receipts of A", 0, mB.receiptsForCurrentAccount().size)
        assertEquals(0, mB.pendingForCurrentAccount().size)
        assertNull(storeB.getDraft(DraftSyncKey("user-B", 9, "rev-9", "python")))

        // Server lookup for A's opId under B's account scope returns NotFound.
        assertEquals(LookupOutcome.NotFound, transport.lookupByOperationId("user-B", aSubmit.receipt.operationId))
        assertEquals(DraftSendResult.PendingNotFound, mB.sendPendingExplicit("user-A", aSubmit.receipt.operationId, userInitiated = true))

        mB.localSave(9, "rev-9", "python", "draft của B", baseVersion = "b9")
        val bSubmit = mB.submitCurrentDraftExplicitly(9, "rev-9", "python", userInitiated = true) as DraftSendResult.Confirmed
        assertEquals(1, mB.draftsForCurrentAccount().size)
        assertEquals(1, mB.receiptsForCurrentAccount().size)
        assertEquals("draft của B", mB.receiptsForCurrentAccount().single().codeSnapshot)
        storeB.close()

        val storeA2 = FileBackedDraftSyncStore(file)
        val mA2 = newManager(storeA2, transport, accountId = "user-A")
        assertEquals(1, mA2.draftsForCurrentAccount().size)
        assertEquals("secret draft of A", mA2.draftsForCurrentAccount().single().code)
        assertEquals(1, mA2.receiptsForCurrentAccount().size)
        assertEquals(aSubmit.receipt.receiptId, mA2.receiptsForCurrentAccount().single().receiptId)
        assertFalse(mA2.receiptsForCurrentAccount().any { it.receiptId == bSubmit.receipt.receiptId })
        assertEquals(1, storeA2.listDrafts("user-A").size)
        assertEquals(1, storeA2.listDrafts("user-B").size)
        storeA2.close()
    }
}
