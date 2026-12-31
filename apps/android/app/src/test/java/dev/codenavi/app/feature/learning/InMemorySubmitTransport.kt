package dev.codenavi.app.feature.learning

/**
 * Test-only failure injection modes for [InMemorySubmitTransport]: the drop point decides whether a
 * send lost its response before storage, after the server received it, or after it finalized.
 */
enum class TransportFailureMode {
    NONE,
    FAIL_BEFORE_SEND,
    FAIL_AFTER_RECEIVE,
    FAIL_AFTER_FINALIZE,
}

/**
 * Test-only in-memory [IntentSubmitTransport]: owns its own receipt table and quota charge counters,
 * so a client process kill never touches server state. The same idempotencyKey returns the original
 * receipt with 0 extra charge. Production wiring uses a canonical HTTP adapter instead (Phase 6 Step C).
 */
class InMemorySubmitTransport : IntentSubmitTransport {
    override var offline: Boolean = false
    var failureMode: TransportFailureMode = TransportFailureMode.NONE
    override var submitPermissionGranted: Boolean = true
    var serverNowMs: Long = 1_000_000L
    var rejection: TransportSendResult.Rejected? = null

    val serverReceipts: MutableMap<String, StoredReceipt> = linkedMapOf()
    val attemptCountChargedByKey: MutableMap<String, Int> = linkedMapOf()
    val submitFinalizeByKey: MutableMap<String, Boolean> = linkedMapOf()
    val serverEventLog: MutableList<String> = mutableListOf()

    var totalAttemptCharged: Int = 0
        private set

    override fun submit(
        idempotencyKey: String,
        codeSnapshot: String,
        finalize: Boolean,
        deadlineServerMs: Long?,
    ): TransportSendResult {
        if (offline || failureMode == TransportFailureMode.FAIL_BEFORE_SEND) {
            serverEventLog.add("transport_drop_before_server:$idempotencyKey")
            return TransportSendResult.NetworkFailure
        }
        if (!submitPermissionGranted) return TransportSendResult.PermissionDenied
        submitFinalizeByKey[idempotencyKey] = finalize
        rejection?.let { rejected ->
            serverEventLog.add("server_reject:$idempotencyKey")
            return rejected
        }

        serverEventLog.add("server_receive:$idempotencyKey")
        val existing = serverReceipts[idempotencyKey]
        val receipt: StoredReceipt
        if (existing != null) {
            receipt = existing
        } else {
            if (deadlineServerMs != null && serverNowMs >= deadlineServerMs) {
                serverEventLog.add("server_reject_closed:$idempotencyKey")
                return TransportSendResult.Rejected("CONTEST_CLOSED")
            }
            receipt = StoredReceipt(
                receiptId = "rcpt-$idempotencyKey",
                idempotencyKey = idempotencyKey,
                codeSnapshot = codeSnapshot,
                finalized = finalize || failureMode == TransportFailureMode.FAIL_AFTER_FINALIZE,
                issuedAtServerMs = serverNowMs,
            )
            serverReceipts[idempotencyKey] = receipt
            attemptCountChargedByKey[idempotencyKey] = (attemptCountChargedByKey[idempotencyKey] ?: 0) + 1
            totalAttemptCharged += 1
        }

        if (failureMode == TransportFailureMode.FAIL_AFTER_RECEIVE ||
            failureMode == TransportFailureMode.FAIL_AFTER_FINALIZE
        ) {
            serverEventLog.add("transport_drop_response:$idempotencyKey")
            return TransportSendResult.NetworkFailure
        }
        return TransportSendResult.Success(receipt)
    }

    override fun lookupReceipt(idempotencyKey: String): ReceiptLookupResult {
        serverEventLog.add("server_lookup:$idempotencyKey")
        if (offline) return ReceiptLookupResult.Offline
        if (!submitPermissionGranted) return ReceiptLookupResult.Forbidden
        val found = serverReceipts[idempotencyKey] ?: return ReceiptLookupResult.NotFound
        return ReceiptLookupResult.Found(found)
    }

    override fun queryServerNowMs(): Long? {
        if (offline) return null
        serverEventLog.add("server_clock_query")
        return serverNowMs
    }
}
