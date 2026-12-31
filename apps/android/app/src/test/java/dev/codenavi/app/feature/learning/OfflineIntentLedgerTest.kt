package dev.codenavi.app.feature.learning

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class OfflineIntentLedgerTest {
    private fun reopenStore(closedStore: InMemoryDiskIntentStore, backing: InMemoryDiskBacking): InMemoryDiskIntentStore {
        closedStore.close()
        assertTrue(closedStore.isClosed)
        try {
            closedStore.read("anything")
            fail("Closed store handle must reject reads")
        } catch (_: IllegalStateException) {
            // Expected: old process handle is dead.
        }
        return InMemoryDiskIntentStore(backing)
    }

    @Test
    fun tc79ThreeFaultPointsPersistBeforeSendQueryBeforeRetryAndChargeAtMostOnce() {
        val clock = MutableTestClock()
        val deadline = 2_000_000L
        val results = mutableListOf<String>()
        val sharedEventLog = mutableListOf<String>()

        // --- 1. failBeforeSend ----------------------------------------------------------------
        run {
            val backing = InMemoryDiskBacking()
            val store = InMemoryDiskIntentStore(backing)
            val transport = InMemorySubmitTransport().apply {
                this.serverNowMs = 1_000_000L
                failureMode = TransportFailureMode.FAIL_BEFORE_SEND
            }
            sharedEventLog.clear()
            val ledger = OfflineIntentLedger(store, transport, clock, eventLog = sharedEventLog)
            val draft = "print('nhap truoc gui')\n"
            val outcome = ledger.actionSubmit("key-before", draft, deadlineServerMs = deadline)
            assertTrue(outcome is SubmitOutcome.PendingUnknown)
            assertEquals("unknown_pending_reconcile", ledger.recordFor("key-before")!!.status.wire)
            assertEquals("Server never received -> 0 charges", 0, transport.totalAttemptCharged)
            assertEquals(draft, ledger.draftText("key-before"))

            val store2 = reopenStore(store, backing)
            transport.failureMode = TransportFailureMode.NONE
            val ledger2 = OfflineIntentLedger(store2, transport, clock, eventLog = sharedEventLog)
            assertEquals("Client keeps draft after process kill", draft, ledger2.draftText("key-before"))
            assertEquals(LedgerStatus.UNKNOWN_PENDING_RECONCILE, ledger2.recordFor("key-before")!!.status)
            // Exponential backoff: first retry is eligible only after backoffBaseMs (default 1000 ms).
            clock.monotonicMs += 1_000L
            val summary = ledger2.reconcile()
            assertEquals(1, summary.retriedSends)

            val rec = ledger2.recordFor("key-before")!!
            assertTrue(rec.status.isConfirmed)
            assertEquals(1, rec.uiConfirmedCount)
            assertEquals(1, transport.totalAttemptCharged)
            assertEquals(1, transport.attemptCountChargedByKey["key-before"])
            assertEquals(draft, ledger2.draftText("key-before"))

            // User presses retry/submit 3 more times: same key never charges or submits twice.
            repeat(3) {
                ledger2.retryByUser("key-before")
                ledger2.actionSubmit("key-before", draft, deadlineServerMs = deadline)
            }
            assertEquals(1, transport.totalAttemptCharged)
            assertEquals(1, transport.attemptCountChargedByKey["key-before"])
            assertEquals(1, ledger2.recordFor("key-before")!!.uiConfirmedCount)
            assertEquals("2 network_send attempts (initial drop + 1 reconcile retry)", 2, sharedEventLog.count { it.startsWith("network_send:key-before") })

            val persistIdx = sharedEventLog.indexOf("persist_intent:key-before")
            val firstSendIdx = sharedEventLog.indexOfFirst { it.startsWith("network_send:key-before") }
            val secondSendIdx = sharedEventLog.indexOfLast { it.startsWith("network_send:key-before") }
            val queryIdx = sharedEventLog.indexOf("query_receipt_before_retry:key-before")
            val persistRcptIdx = sharedEventLog.indexOf("persist_receipt:key-before")
            val uiConfirmIdx = sharedEventLog.indexOf("ui_mark_confirmed:key-before")
            assertTrue(persistIdx in 0 until firstSendIdx)
            assertTrue(queryIdx in (firstSendIdx + 1) until secondSendIdx)
            assertTrue(persistRcptIdx in (secondSendIdx + 1) until uiConfirmIdx)
            assertEquals("Server received exactly once (no extra receive for duplicate taps)", 1, transport.serverEventLog.count { it == "server_receive:key-before" })

            results.add(
                """{"point":"failBeforeSend","finalStatus":"${rec.status.wire}","attemptChargedOnServer":${transport.attemptCountChargedByKey["key-before"]},"totalCharged":${transport.totalAttemptCharged},"networkSendEvents":2,"queryBeforeRetryCount":${sharedEventLog.count { it == "query_receipt_before_retry:key-before" }},"draftPreserved":true,"uiConfirmCount":${rec.uiConfirmedCount}}""",
            )
        }

        // --- 2. failAfterReceive ---------------------------------------------------------------
        run {
            sharedEventLog.clear()
            val backing = InMemoryDiskBacking()
            val store = InMemoryDiskIntentStore(backing)
            val transport = InMemorySubmitTransport().apply {
                this.serverNowMs = 1_000_000L
                failureMode = TransportFailureMode.FAIL_AFTER_RECEIVE
            }
            val ledger = OfflineIntentLedger(store, transport, clock, eventLog = sharedEventLog)
            val draft = "select 1 -- nhap sau nhan\n"
            val outcome = ledger.actionSubmit("key-recv", draft, deadlineServerMs = deadline)
            assertTrue(outcome is SubmitOutcome.PendingUnknown)
            assertEquals(1, transport.totalAttemptCharged) // server already charged once
            assertEquals("Client never reports fake success", LedgerStatus.UNKNOWN_PENDING_RECONCILE, ledger.recordFor("key-recv")!!.status)
            val serverReceiptId = transport.serverReceipts.getValue("key-recv").receiptId

            val store2 = reopenStore(store, backing)
            transport.failureMode = TransportFailureMode.NONE
            val ledger2 = OfflineIntentLedger(store2, transport, clock, eventLog = sharedEventLog)
            val summary = ledger2.reconcile()
            assertEquals(0, summary.retriedSends)
            val rec = ledger2.recordFor("key-recv")!!
            assertTrue(rec.status.isConfirmed)
            assertEquals(serverReceiptId, rec.receiptId)
            assertEquals(1, rec.uiConfirmedCount)
            assertEquals("Total charges remain 1, no second submit to server", 1, transport.totalAttemptCharged)
            assertEquals(1, transport.attemptCountChargedByKey["key-recv"])
            assertEquals(1, transport.serverEventLog.count { it == "server_receive:key-recv" })
            assertEquals("network_send never repeated after response loss", 1, sharedEventLog.count { it.startsWith("network_send:key-recv") })
            assertEquals(draft, ledger2.draftText("key-recv"))

            val queryIdx = sharedEventLog.indexOf("query_receipt_before_retry:key-recv")
            val persistRcptIdx = sharedEventLog.indexOf("persist_receipt:key-recv")
            val uiConfirmIdx = sharedEventLog.indexOf("ui_mark_confirmed:key-recv")
            assertTrue(queryIdx >= 0 && queryIdx < persistRcptIdx && persistRcptIdx < uiConfirmIdx)

            results.add(
                """{"point":"failAfterReceive","finalStatus":"${rec.status.wire}","attemptChargedOnServer":1,"totalCharged":${transport.totalAttemptCharged},"networkSendEvents":1,"sameReceiptAdopted":true,"draftPreserved":true,"uiConfirmCount":${rec.uiConfirmedCount}}""",
            )
        }

        // --- 3. failAfterFinalize --------------------------------------------------------------
        run {
            sharedEventLog.clear()
            val backing = InMemoryDiskBacking()
            val store = InMemoryDiskIntentStore(backing)
            val transport = InMemorySubmitTransport().apply {
                this.serverNowMs = 1_000_000L
                failureMode = TransportFailureMode.FAIL_AFTER_FINALIZE
            }
            val ledger = OfflineIntentLedger(store, transport, clock, eventLog = sharedEventLog)
            val draft = "// finalize roi mat response\n"
            ledger.actionSubmit("key-fin", draft, deadlineServerMs = deadline, finalize = true)
            assertTrue(transport.serverReceipts.getValue("key-fin").finalized)
            assertEquals(1, transport.totalAttemptCharged)

            val store2 = reopenStore(store, backing)
            // Client store still holds pending intent before reconcile.
            val persistedPending = OfflineIntentLedger(store2, transport, clock, eventLog = sharedEventLog)
            assertEquals(LedgerStatus.UNKNOWN_PENDING_RECONCILE, persistedPending.recordFor("key-fin")!!.status)

            transport.failureMode = TransportFailureMode.NONE
            val summary = persistedPending.reconcile()
            assertEquals(0, summary.retriedSends)
            val rec = persistedPending.recordFor("key-fin")!!
            assertEquals(LedgerStatus.TERMINAL, rec.status)
            assertTrue(rec.finalizedReceipt)
            assertEquals(1, rec.uiConfirmedCount)
            assertEquals(1, transport.totalAttemptCharged)
            assertEquals(1, transport.serverEventLog.count { it == "server_receive:key-fin" })
            assertEquals(draft, persistedPending.draftText("key-fin"))

            // Reconcile again: no state change, still 1 UI confirmation.
            persistedPending.reconcile()
            assertEquals(1, persistedPending.recordFor("key-fin")!!.uiConfirmedCount)
            assertEquals(1, sharedEventLog.count { it == "ui_mark_confirmed:key-fin" })

            results.add(
                """{"point":"failAfterFinalize","finalStatus":"${rec.status.wire}","attemptChargedOnServer":1,"totalCharged":${transport.totalAttemptCharged},"networkSendEvents":1,"finalizedReceipt":true,"draftPreserved":true,"uiConfirmCount":${rec.uiConfirmedCount}}""",
            )
        }

        LearningTestEvidence.writeMetrics(
            "tc79-recovery",
            "{\"contract\":\"$OFFLINE_LEDGER_CONTRACT_LABEL\",\"maxChargePerIntent\":1,\"points\":[${results.joinToString(",")}]}",
        )
    }

    @Test
    fun tc79ExpiredContestNeverAutoSubmitsAfterReconnectAndPreservesDraftAndOldReceipt() {
        val clock = MutableTestClock()
        val endAt = 5_000_000L
        val backing = InMemoryDiskBacking()
        val store = InMemoryDiskIntentStore(backing)
        val transport = InMemorySubmitTransport().apply { serverNowMs = endAt - 30_000L }
        val log = mutableListOf<String>()
        val ledger = OfflineIntentLedger(store, transport, clock, eventLog = log)

        // Already confirmed draft before deadline keeps its receipt after deadline.
        val confirmedBefore = ledger.actionSubmit("key-confirmed-early", "print('xong som')", deadlineServerMs = endAt)
        assertTrue(confirmedBefore is SubmitOutcome.Confirmed)

        // Unreceipted intent drops before send right before deadline.
        transport.failureMode = TransportFailureMode.FAIL_BEFORE_SEND
        ledger.actionSubmit("key-expire", "print('nhap giu lai de xem')\n", deadlineServerMs = endAt)
        assertEquals(LedgerStatus.UNKNOWN_PENDING_RECONCILE, ledger.recordFor("key-expire")!!.status)

        // Reconnect AFTER contest endAt per server clock.
        transport.serverNowMs = endAt + 120_000L
        transport.failureMode = TransportFailureMode.NONE
        val sendsBefore = log.count { it.startsWith("network_send") }
        val summary = ledger.reconcile()
        assertEquals(0, summary.retriedSends)
        assertEquals(1, summary.expiredNotSubmitted)
        assertEquals(sendsBefore, log.count { it.startsWith("network_send") })

        val expired = ledger.recordFor("key-expire")!!
        assertEquals("expired_not_submitted", expired.status.wire)
        assertEquals(0, transport.attemptCountChargedByKey["key-expire"] ?: 0)
        assertEquals("print('nhap giu lai de xem')\n", expired.codeSnapshot)
        assertEquals(expired.codeSnapshot, ledger.draftText("key-expire"))

        // Manual retry on expired intent also refuses to submit.
        val manual = ledger.retryByUser("key-expire")
        assertTrue(manual is SubmitOutcome.ExpiredNotSubmitted)
        assertEquals(0, transport.totalAttemptCharged - 1) // only the early confirmed draft ever charged

        // Old confirmed receipt untouched by reconcile after deadline.
        val early = ledger.recordFor("key-confirmed-early")!!
        assertTrue(early.status.isConfirmed)
        assertNotNull(early.receiptId)

        // Server-side deadline rejection also yields expired_not_submitted without charging.
        transport.serverNowMs = endAt + 5_000L
        val directLate = ledger.actionSubmit("key-direct-late", "print('late')", deadlineServerMs = endAt)
        assertTrue(directLate is SubmitOutcome.ExpiredNotSubmitted)
        assertEquals(1, transport.totalAttemptCharged)
    }

    @Test
    fun receiptConflictIsRejectedWithoutSilentOverwriteAndPermissionAndLocalDraftRulesHold() {
        val clock = MutableTestClock()
        val transport = InMemorySubmitTransport().apply { serverNowMs = 10_000L }
        val backing = InMemoryDiskBacking()
        val store = InMemoryDiskIntentStore(backing)
        val ledger = OfflineIntentLedger(store, transport, clock)

        transport.failureMode = TransportFailureMode.FAIL_AFTER_RECEIVE
        ledger.actionSubmit("k-rc", "draft code", deadlineServerMs = 999_999L)
        val serverReceipt = transport.serverReceipts.getValue("k-rc")
        assertNull(ledger.recordFor("k-rc")!!.receiptId)

        // Simulate a different receipt persisted locally by another writer for same idempotency key.
        val otherReceipt = serverReceipt.copy(receiptId = "rcpt-already-on-disk")
        injectServerReceiptIntoStoreForTest(store, otherReceipt)
        transport.failureMode = TransportFailureMode.NONE
        val reconcileResult = ledger.reconcile()
        // Receipt from server (rcpt-k-rc) conflicts with persisted receipt (rcpt-already-on-disk).
        assertEquals(0, reconcileResult.receiptsRecovered)
        val after = ledger.recordFor("k-rc")!!
        assertFalse(after.status.isConfirmed)
        assertEquals(0, after.uiConfirmedCount)
        val rawStored = String(store.read("receipt:k-rc")!!, Charsets.UTF_8)
        assertTrue(rawStored.contains("rcpt-already-on-disk"))
        assertFalse(rawStored.contains("\"receiptId\":\"${serverReceipt.receiptId}\""))

        // Permission revocation blocks retry sends.
        transport.submitPermissionGranted = false
        ledger.actionSubmit("k-perm", "no quyen nhung giu nhap", deadlineServerMs = 999_999L)
        // actionSubmit while !submitPermissionGranted hits transport PermissionDenied on first send.
        val permRec = ledger.recordFor("k-perm")!!
        assertTrue(permRec.permissionBlocked)
        val sendsBefore = transport.serverEventLog.count { it == "server_receive:k-perm" }
        ledger.reconcile()
        assertEquals(sendsBefore, transport.serverEventLog.count { it == "server_receive:k-perm" })
        assertEquals("no quyen nhung giu nhap", ledger.draftText("k-perm"))

        // Local-only draft mode: two device stores keep independent drafts and reject remote write.
        val storeDevice1 = InMemoryDiskIntentStore(InMemoryDiskBacking())
        val storeDevice2 = InMemoryDiskIntentStore(InMemoryDiskBacking())
        val l1 = OfflineIntentLedger(storeDevice1, InMemorySubmitTransport(), clock, localOnlyMode = true)
        val l2 = OfflineIntentLedger(storeDevice2, InMemorySubmitTransport(), clock, localOnlyMode = true)
        l1.saveLocalDraft("b1", "nhap may 1")
        l2.saveLocalDraft("b1", "nhap may 2")
        assertFalse(l1.applyRemoteDraftWrite("b1", "ghi tu xa de"))
        assertEquals("nhap may 1", l1.readLocalDraft("b1"))
        assertEquals("nhap may 2", l2.readLocalDraft("b1"))
    }

    @Test
    fun permanent4xxStopsAtRejectedTerminalSkipsReconcileAndKeepsAccountAndFinalizePerRecord() {
        val clock = MutableTestClock()
        val transport = InMemorySubmitTransport().apply { serverNowMs = 10_000L }
        val backing = InMemoryDiskBacking()
        val store = InMemoryDiskIntentStore(backing)
        val ledger = OfflineIntentLedger(store, transport, clock)

        transport.rejection = TransportSendResult.Rejected("VALIDATION_FAILED", httpStatus = 422)
        val rejectedOutcome = ledger.actionSubmit(
            idempotencyKey = "key-4xx",
            code = "invalid code",
            deadlineServerMs = 999_999L,
            finalize = true,
            accountId = "account-A",
        )
        assertTrue(rejectedOutcome is SubmitOutcome.Rejected)
        val rejected = ledger.recordFor("key-4xx")!!
        assertEquals(LedgerStatus.REJECTED_TERMINAL, rejected.status)
        assertEquals("account-A", rejected.accountId)
        assertEquals("VALIDATION_FAILED", rejected.rejectionCode)

        // Persisted accountId survives process death and reconcile never retries or re-queries terminal 4xx.
        val reopened = OfflineIntentLedger(reopenStore(store, backing), transport, clock)
        assertEquals("account-A", reopened.recordFor("key-4xx")!!.accountId)
        val sendsBefore = transport.serverEventLog.count { it.startsWith("server_reject:key-4xx") }
        val summary = reopened.reconcile()
        assertEquals(0, summary.retriedSends)
        assertEquals(sendsBefore, transport.serverEventLog.count { it.startsWith("server_reject:key-4xx") })
        assertEquals(0, transport.serverEventLog.count { it == "server_lookup:key-4xx" })
        val manualRetry = reopened.retryByUser("key-4xx")
        assertTrue(manualRetry is SubmitOutcome.Rejected)
        assertEquals(0, transport.serverEventLog.count { it == "server_receive:key-4xx" })
        assertEquals("account-A", reopened.persistedRecordFor("key-4xx")!!.accountId)
        assertEquals(LedgerStatus.REJECTED_TERMINAL, reopened.persistedRecordFor("key-4xx")!!.status)

        // Per-record finalize: one non-finalized intent and one finalized intent keep their own flag.
        transport.rejection = null
        transport.offline = true
        reopened.actionSubmit("key-not-final", "draft text", deadlineServerMs = 999_999L, finalize = false, accountId = "account-B")
        transport.offline = false
        val sentFinal = reopened.actionSubmit("key-final", "final text", deadlineServerMs = 999_999L, finalize = true, accountId = "account-B")
        assertTrue(sentFinal is SubmitOutcome.Confirmed)
        assertEquals(LedgerStatus.TERMINAL, reopened.recordFor("key-final")!!.status)
        val reconciled = reopened.reconcile()
        assertEquals(1, reconciled.retriedSends)
        assertEquals(false, transport.submitFinalizeByKey["key-not-final"])
        assertEquals(true, transport.submitFinalizeByKey["key-final"])
        assertEquals(LedgerStatus.ACCEPTED, reopened.recordFor("key-not-final")!!.status)
        assertEquals("account-B", reopened.recordFor("key-not-final")!!.accountId)
        assertEquals(false, reopened.recordFor("key-not-final")!!.finalize)
        assertEquals(true, reopened.recordFor("key-final")!!.finalize)
    }

    @Test
    fun exponentialBackoffAndMaxAttemptsBoundRetryStorm() {
        val clock = MutableTestClock()
        val transport = InMemorySubmitTransport().apply {
            serverNowMs = 10_000L
            failureMode = TransportFailureMode.FAIL_BEFORE_SEND
        }
        val store = InMemoryDiskIntentStore(InMemoryDiskBacking())
        val ledger = OfflineIntentLedger(
            store = store,
            transport = transport,
            clock = clock,
            maxAttempts = 3,
            backoffBaseMs = 1_000L,
            backoffMaxMs = 10_000L,
        )
        val first = ledger.actionSubmit("key-backoff", "draft", deadlineServerMs = 999_999L, accountId = "account-A")
        assertTrue(first is SubmitOutcome.PendingUnknown)
        assertEquals(1, ledger.recordFor("key-backoff")!!.sendAttempts)

        // Attempt 1 -> wait 1000 ms: immediate reconcile is suppressed by backoff.
        var summary = ledger.reconcile()
        assertEquals(0, summary.retriedSends)
        assertEquals(1, ledger.recordFor("key-backoff")!!.sendAttempts)
        assertTrue(ledger.eventLog.any { it == "retry_backoff_active:key-backoff" })

        clock.monotonicMs += 1_000L
        summary = ledger.reconcile()
        assertEquals(1, summary.retriedSends)
        assertEquals(2, ledger.recordFor("key-backoff")!!.sendAttempts)

        // Attempt 2 -> wait 2000 ms (exponential), not 1000 ms.
        clock.monotonicMs += 1_000L
        assertEquals(0, ledger.reconcile().retriedSends)
        clock.monotonicMs += 1_000L
        summary = ledger.reconcile()
        assertEquals(1, summary.retriedSends)
        assertEquals(3, ledger.recordFor("key-backoff")!!.sendAttempts)

        // maxAttempts=3 reached: even after long wait, reconcile performs zero additional sends.
        clock.monotonicMs += 1_000_000L
        summary = ledger.reconcile()
        assertEquals(0, summary.retriedSends)
        assertEquals(3, ledger.recordFor("key-backoff")!!.sendAttempts)
        assertEquals(3, transport.serverEventLog.count { it == "transport_drop_before_server:key-backoff" })
        assertTrue(ledger.eventLog.any { it == "retry_max_attempts_reached:key-backoff" })
    }
}
