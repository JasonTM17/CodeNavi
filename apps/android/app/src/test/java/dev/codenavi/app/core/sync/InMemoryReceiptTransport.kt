package dev.codenavi.app.core.sync

import java.nio.charset.StandardCharsets

/**
 * Test-only in-memory [ReceiptTransport]: owns its own receipt table, job table and quota counters,
 * so a client close/reopen never loses server state. Never charged twice for the same operation or the
 * same payload fingerprint; rejects one operationId with a different fingerprint using HTTP 409
 * conflict semantics. Production wiring uses a canonical HTTP adapter instead (Phase 6 Step C).
 */
open class InMemoryReceiptTransport : ReceiptTransport {
    override var offline: Boolean = false
    var dropNextResponseAfterCommit: Boolean = false
    var failNextLookupOffline: Boolean = false

    final override var postSubmitCalls: Int = 0
        private set
    var lookupByOperationCalls: Int = 0
        private set
    var lookupByFingerprintCalls: Int = 0
        private set
    var quotaConsumed: Int = 0
        private set
    var jobsCreated: Int = 0
        private set
    var serverClockMs: Long = 10_000L

    val eventLog = mutableListOf<String>()
    private val receiptsByAccountAndOp = linkedMapOf<String, DraftSubmissionReceipt>()
    private val receiptsByAccountAndFingerprint = linkedMapOf<String, DraftSubmissionReceipt>()
    private val orderedReceipts = mutableListOf<DraftSubmissionReceipt>()

    val totalReceiptCountOnServer: Int get() = orderedReceipts.size
    fun receiptsOnServerForAccount(accountId: String): List<DraftSubmissionReceipt> =
        orderedReceipts.filter { it.accountId == accountId }

    override fun submit(envelope: SubmitEnvelope): TransportResponse {
        postSubmitCalls += 1
        eventLog.add("POST_SUBMIT:${envelope.operationId}")
        if (offline) {
            eventLog.add("DROP_BEFORE_SERVER:${envelope.operationId}")
            return TransportResponse.NetworkFailure
        }

        val opKey = "${envelope.accountId}|${envelope.operationId}"
        val fpKey = "${envelope.accountId}|${envelope.payloadFingerprint}"
        val existingByOp = receiptsByAccountAndOp[opKey]
        if (existingByOp != null && existingByOp.payloadFingerprint != envelope.payloadFingerprint) {
            eventLog.add("HTTP_409_CONFLICT:${envelope.operationId}")
            return TransportResponse.HttpConflict(
                statusCode = 409,
                code = "OPERATION_PAYLOAD_MISMATCH",
                existingReceipt = existingByOp,
            )
        }

        var replayedSameOp = false
        var dedupedByFingerprint = false
        val receipt: DraftSubmissionReceipt = when {
            existingByOp != null -> {
                replayedSameOp = true
                existingByOp
            }
            receiptsByAccountAndFingerprint[fpKey] != null -> {
                dedupedByFingerprint = true
                val found = receiptsByAccountAndFingerprint.getValue(fpKey)
                receiptsByAccountAndOp[opKey] = found // alias lookup for this opId to the existing receipt
                found
            }
            else -> {
                jobsCreated += 1
                quotaConsumed += 1
                val created = DraftSubmissionReceipt(
                    receiptId = "R-${orderedReceipts.size + 1}",
                    operationId = envelope.operationId,
                    idempotencyKey = envelope.idempotencyKey,
                    accountId = envelope.accountId,
                    key = envelope.key,
                    localVersion = envelope.localVersion,
                    baseVersion = envelope.baseVersion,
                    codeSnapshot = String(envelope.codeSnapshot.toByteArray(StandardCharsets.UTF_8), StandardCharsets.UTF_8),
                    payloadFingerprint = envelope.payloadFingerprint,
                    serverRecordId = "record-${jobsCreated}",
                    issuedAtServerMs = ++serverClockMs,
                )
                orderedReceipts.add(created)
                receiptsByAccountAndOp[opKey] = created
                receiptsByAccountAndFingerprint[fpKey] = created
                created
            }
        }

        if (dropNextResponseAfterCommit) {
            dropNextResponseAfterCommit = false
            offline = true // connection cut immediately after commit
            eventLog.add("DROP_RESPONSE_AFTER_COMMIT:${envelope.operationId}")
            return TransportResponse.NetworkFailure
        }
        return TransportResponse.Ok(
            receipt = receipt,
            replayedSameOperation = replayedSameOp,
            dedupedByFingerprint = dedupedByFingerprint,
        )
    }

    override fun lookupByOperationId(accountId: String, operationId: String): LookupOutcome {
        lookupByOperationCalls += 1
        eventLog.add("LOOKUP_OP:$accountId:$operationId")
        if (offline || failNextLookupOffline) {
            failNextLookupOffline = false
            return LookupOutcome.Offline
        }
        val found = receiptsByAccountAndOp["$accountId|$operationId"]
            ?.takeIf { it.accountId == accountId } ?: return LookupOutcome.NotFound
        return LookupOutcome.Found(found)
    }

    override fun lookupByFingerprint(accountId: String, fingerprint: String): LookupOutcome {
        lookupByFingerprintCalls += 1
        eventLog.add("LOOKUP_FP:$accountId:$fingerprint")
        if (offline) return LookupOutcome.Offline
        val found = receiptsByAccountAndFingerprint["$accountId|$fingerprint"]
            ?.takeIf { it.accountId == accountId } ?: return LookupOutcome.NotFound
        return LookupOutcome.Found(found)
    }
}
