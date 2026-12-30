package dev.codenavi.app.core.sync

import java.nio.charset.StandardCharsets
import java.util.UUID

data class SubmitEnvelope(
    val accountId: String,
    val operationId: String,
    val idempotencyKey: String,
    val key: DraftSyncKey,
    val localVersion: Long,
    val baseVersion: String,
    val codeSnapshot: String,
    val payloadFingerprint: String,
)

sealed interface FakeTransportResponse {
    data class Ok(
        val receipt: DraftSubmissionReceipt,
        val replayedSameOperation: Boolean = false,
        val dedupedByFingerprint: Boolean = false,
    ) : FakeTransportResponse

    data object NetworkFailure : FakeTransportResponse

    data class HttpConflict(
        val statusCode: Int = 409,
        val code: String,
        val existingReceipt: DraftSubmissionReceipt,
    ) : FakeTransportResponse
}

sealed interface FakeLookupOutcome {
    data class Found(val receipt: DraftSubmissionReceipt) : FakeLookupOutcome
    data object NotFound : FakeLookupOutcome
    data object Offline : FakeLookupOutcome
}

/**
 * Independent fake submission server: owns its own receipt table, job table and quota counters.
 * Survives client close/reopen; never charged twice for same operation or same payload fingerprint;
 * rejects same operationId with different payload fingerprint using HTTP 409 conflict semantics.
 */
open class FakeReceiptServer {
    var offline: Boolean = false
    var dropNextResponseAfterCommit: Boolean = false
    var failNextLookupOffline: Boolean = false

    var postSubmitCalls: Int = 0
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

    open fun submit(envelope: SubmitEnvelope): FakeTransportResponse {
        postSubmitCalls += 1
        eventLog.add("POST_SUBMIT:${envelope.operationId}")
        if (offline) {
            eventLog.add("DROP_BEFORE_SERVER:${envelope.operationId}")
            return FakeTransportResponse.NetworkFailure
        }

        val opKey = "${envelope.accountId}|${envelope.operationId}"
        val fpKey = "${envelope.accountId}|${envelope.payloadFingerprint}"
        val existingByOp = receiptsByAccountAndOp[opKey]
        if (existingByOp != null && existingByOp.payloadFingerprint != envelope.payloadFingerprint) {
            eventLog.add("HTTP_409_CONFLICT:${envelope.operationId}")
            return FakeTransportResponse.HttpConflict(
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
            return FakeTransportResponse.NetworkFailure
        }
        return FakeTransportResponse.Ok(
            receipt = receipt,
            replayedSameOperation = replayedSameOp,
            dedupedByFingerprint = dedupedByFingerprint,
        )
    }

    open fun lookupByOperationId(accountId: String, operationId: String): FakeLookupOutcome {
        lookupByOperationCalls += 1
        eventLog.add("LOOKUP_OP:$accountId:$operationId")
        if (offline || failNextLookupOffline) {
            failNextLookupOffline = false
            return FakeLookupOutcome.Offline
        }
        val found = receiptsByAccountAndOp["$accountId|$operationId"]
            ?.takeIf { it.accountId == accountId } ?: return FakeLookupOutcome.NotFound
        return FakeLookupOutcome.Found(found)
    }

    open fun lookupByFingerprint(accountId: String, fingerprint: String): FakeLookupOutcome {
        lookupByFingerprintCalls += 1
        eventLog.add("LOOKUP_FP:$accountId:$fingerprint")
        if (offline) return FakeLookupOutcome.Offline
        val found = receiptsByAccountAndFingerprint["$accountId|$fingerprint"]
            ?.takeIf { it.accountId == accountId } ?: return FakeLookupOutcome.NotFound
        return FakeLookupOutcome.Found(found)
    }
}

sealed interface DraftSendResult {
    data class Confirmed(
        val receipt: DraftSubmissionReceipt,
        val recoveredByLookup: Boolean,
        val duplicateTapIgnored: Boolean = false,
    ) : DraftSendResult

    data class PendingUnknown(val operation: PendingReceiptOperation) : DraftSendResult
    data class PendingOffline(val operation: PendingReceiptOperation) : DraftSendResult

    data class Conflict409(
        val code: String,
        val existingReceipt: DraftSubmissionReceipt,
    ) : DraftSendResult

    data object RejectedNoUserIntent : DraftSendResult
    data object NoDraft : DraftSendResult
    data object PendingNotFound : DraftSendResult
}

data class NetworkRestoreSummary(
    val stillOffline: Boolean,
    val recoveredReceipts: Int,
    val autoSubmissionsPerformed: Int,
    val postCallsDuringRestore: Int,
)

sealed interface RemoteDraftApplyResult {
    data class KeptLocalOnly(val local: RecoverableDraft) : RemoteDraftApplyResult
    data class UpdatedClean(val local: RecoverableDraft) : RemoteDraftApplyResult
    data class ConflictKeptBoth(val conflict: DraftVersionConflict) : RemoteDraftApplyResult
}

/**
 * Draft + receipt recovery manager bound to ONE active accountId. Creates fresh instances against the
 * same DraftSyncStore to simulate app close/reopen (all durable state is read from store on demand).
 */
class DraftReceiptSyncManager(
    val accountId: String,
    private val store: DraftSyncStore,
    val transport: FakeReceiptServer,
    private val clock: () -> Long = { System.currentTimeMillis() },
    private val sharedJournal: MutableList<String>? = null,
) {
    private val _journal = sharedJournal ?: mutableListOf()
    val journal: List<String> get() = synchronized(_journal) { _journal.toList() }

    var autoSubmitCount: Int = 0
        private set

    private fun log(line: String) {
        synchronized(_journal) { _journal.add(line) }
    }

    /** Offline-first local save: writes immediately to store, touches zero network functions. */
    fun localSave(
        problemId: Int,
        revisionId: String,
        runtimeId: String,
        code: String,
        cursorPosition: Int = code.length,
        baseVersion: String = revisionId,
        nowMs: Long = clock(),
    ): RecoverableDraft {
        val key = DraftSyncKey(accountId, problemId, revisionId, runtimeId)
        val prev = store.getDraft(key)
        val nextVersion = (prev?.localVersion ?: 0L) + 1L
        val draft = RecoverableDraft(
            key = key,
            code = code,
            cursorPosition = cursorPosition.coerceIn(0, code.length),
            localVersion = nextVersion,
            baseVersion = if (prev != null && baseVersion == revisionId) prev.baseVersion else baseVersion,
            currentVersionSubmissionCount = 0,
            updatedAtEpochMs = nowMs,
        )
        store.putDraft(draft)
        log("LOCAL_SAVE:${key.compositeId}:v${draft.localVersion}")
        return draft
    }

    fun draftsForCurrentAccount(): List<RecoverableDraft> = store.listDrafts(accountId)
    fun receiptsForCurrentAccount(): List<DraftSubmissionReceipt> = store.listReceipts(accountId)
    fun pendingForCurrentAccount(): List<PendingReceiptOperation> = store.listPending(accountId)
    fun conflictFor(key: DraftSyncKey): DraftVersionConflict? = store.getConflict(key)

    /** Explicit user Submit of current editor draft. Always issues a fresh operationId and idempotencyKey. */
    fun submitCurrentDraftExplicitly(
        problemId: Int,
        revisionId: String,
        runtimeId: String,
        userInitiated: Boolean,
    ): DraftSendResult {
        if (!userInitiated) return DraftSendResult.RejectedNoUserIntent
        val key = DraftSyncKey(accountId, problemId, revisionId, runtimeId)
        val draft = store.getDraft(key) ?: return DraftSendResult.NoDraft
        return createAndSendFreshOperation(draft)
    }

    private fun createAndSendFreshOperation(draft: RecoverableDraft): DraftSendResult {
        val opId = "op" + UUID.randomUUID().toString().replace("-", "")
        val idemKey = "ik" + UUID.randomUUID().toString().replace("-", "")
        val pending = PendingReceiptOperation(
            operationId = opId,
            idempotencyKey = idemKey,
            accountId = accountId,
            key = draft.key,
            localVersion = draft.localVersion,
            baseVersion = draft.baseVersion,
            codeSnapshot = String(draft.code.toByteArray(StandardCharsets.UTF_8), StandardCharsets.UTF_8),
            payloadFingerprint = draftPayloadFingerprint(draft.key, draft.code),
            status = PendingOpStatus.SEND_INTENT_PERSISTED,
            createdAtEpochMs = clock(),
        )
        // Write-ahead intent persisted BEFORE any network call.
        store.putPending(pending)
        log("PERSIST_INTENT:$opId")
        return executeSendWithLookup(pending)
    }

    /** Explicit user retry of an existing pending operation: frozen snapshot, lookup-before-send. */
    fun sendPendingExplicit(accountId: String, operationId: String, userInitiated: Boolean): DraftSendResult {
        if (!userInitiated) return DraftSendResult.RejectedNoUserIntent
        if (accountId != this.accountId) return DraftSendResult.PendingNotFound
        val pending = store.getPending(accountId, operationId) ?: return DraftSendResult.PendingNotFound
        if (pending.status == PendingOpStatus.RESOLVED_RECEIPT) {
            val alreadyLocal = store.listReceipts(accountId).firstOrNull { it.operationId == operationId }
            if (alreadyLocal != null) {
                return DraftSendResult.Confirmed(alreadyLocal, recoveredByLookup = false, duplicateTapIgnored = true)
            }
        }
        return executeSendWithLookup(pending)
    }

    private fun executeSendWithLookup(pending: PendingReceiptOperation): DraftSendResult {
        val inFlight = pending.copy(status = PendingOpStatus.IN_FLIGHT_UNKNOWN)
        store.putPending(inFlight)

        // 1) Lookup pending operation ID before sending.
        log("LOOKUP_BEFORE_SEND_OP:${pending.operationId}")
        when (val byOp = transport.lookupByOperationId(pending.accountId, pending.operationId)) {
            is FakeLookupOutcome.Found -> {
                log("LOOKUP_HIT_OP:${pending.operationId}:${byOp.receipt.receiptId}")
                return acceptReceipt(inFlight, byOp.receipt, recoveredByLookup = true)
            }
            FakeLookupOutcome.Offline -> {
                store.putPending(pending.copy(status = PendingOpStatus.SEND_INTENT_PERSISTED))
                log("LOOKUP_OFFLINE:${pending.operationId}")
                return DraftSendResult.PendingOffline(inFlight)
            }
            FakeLookupOutcome.NotFound -> Unit
        }

        // 2) Lookup by payload fingerprint: same content already has a server receipt -> reuse, 0 new job/quota.
        log("LOOKUP_BEFORE_SEND_FP:${pending.payloadFingerprint}")
        when (val byFp = transport.lookupByFingerprint(pending.accountId, pending.payloadFingerprint)) {
            is FakeLookupOutcome.Found -> {
                log("LOOKUP_HIT_FP:${pending.operationId}:${byFp.receipt.receiptId}")
                return acceptReceipt(inFlight, byFp.receipt, recoveredByLookup = true)
            }
            FakeLookupOutcome.Offline -> {
                store.putPending(pending.copy(status = PendingOpStatus.SEND_INTENT_PERSISTED))
                return DraftSendResult.PendingOffline(inFlight)
            }
            FakeLookupOutcome.NotFound -> Unit
        }

        val envelope = SubmitEnvelope(
            accountId = inFlight.accountId,
            operationId = inFlight.operationId,
            idempotencyKey = inFlight.idempotencyKey,
            key = inFlight.key,
            localVersion = inFlight.localVersion,
            baseVersion = inFlight.baseVersion,
            codeSnapshot = inFlight.codeSnapshot,
            payloadFingerprint = inFlight.payloadFingerprint,
        )
        return when (val response = transport.submit(envelope)) {
            is FakeTransportResponse.Ok -> {
                if (!response.replayedSameOperation && !response.dedupedByFingerprint) {
                    log("SEND_POST_CREATED_RECEIPT:${response.receipt.receiptId}")
                }
                acceptReceipt(
                    inFlight,
                    response.receipt,
                    recoveredByLookup = response.replayedSameOperation || response.dedupedByFingerprint,
                )
            }
            FakeTransportResponse.NetworkFailure -> {
                store.putPending(inFlight.copy(status = PendingOpStatus.IN_FLIGHT_UNKNOWN))
                log("RESPONSE_UNKNOWN_IN_FLIGHT:${inFlight.operationId}")
                DraftSendResult.PendingUnknown(inFlight)
            }
            is FakeTransportResponse.HttpConflict -> {
                log("SERVER_REJECT_409:${inFlight.operationId}:${response.code}")
                store.putReceipt(response.existingReceipt) // original receipt preserved idempotently
                store.putPending(inFlight.copy(status = PendingOpStatus.RESOLVED_RECEIPT))
                DraftSendResult.Conflict409(response.code, response.existingReceipt)
            }
        }
    }

    private fun acceptReceipt(
        pending: PendingReceiptOperation,
        receipt: DraftSubmissionReceipt,
        recoveredByLookup: Boolean,
    ): DraftSendResult {
        val alreadyKnown = store.listReceipts(pending.accountId)
            .any { it.receiptId == receipt.receiptId }
        store.putReceipt(receipt) // idempotent by (accountId, receiptId) and (accountId, operationId)
        store.putPending(pending.copy(status = PendingOpStatus.RESOLVED_RECEIPT))
        log("RECEIPT_PERSISTED:${receipt.receiptId}")

        val draft = store.getDraft(pending.key)
        if (!alreadyKnown && draft != null && draft.localVersion == pending.localVersion) {
            // Submission count belongs to the submitted snapshot version, never to a newer local version.
            store.putDraft(
                draft.copy(currentVersionSubmissionCount = draft.currentVersionSubmissionCount + 1),
            )
        }
        val current = store.getDraft(pending.key)
        if (current != null && current.localVersion == pending.localVersion) {
            log("UI_CONFIRM_RECEIPT:${receipt.receiptId}:v${current.localVersion}")
        } else {
            log("RECEIPT_FOR_OLDER_SNAPSHOT_NO_UI_OVERWRITE:${receipt.receiptId}")
        }
        return DraftSendResult.Confirmed(receipt, recoveredByLookup = recoveredByLookup)
    }

    /**
     * Network reconnect handler: ONLY reconciles already-persisted pending operation IDs by lookup.
     * Never POSTs code and never auto-submits the current draft or a newer local edit.
     */
    fun onNetworkRestored(): NetworkRestoreSummary {
        if (transport.offline) {
            return NetworkRestoreSummary(
                stillOffline = true,
                recoveredReceipts = 0,
                autoSubmissionsPerformed = 0,
                postCallsDuringRestore = 0,
            )
        }
        val postsBefore = transport.postSubmitCalls
        var recovered = 0
        val unresolved = store.listPending(accountId).filter { it.status != PendingOpStatus.RESOLVED_RECEIPT }
        for (pending in unresolved) {
            log("RECONNECT_LOOKUP_ONLY:${pending.operationId}")
            when (val outcome = transport.lookupByOperationId(accountId, pending.operationId)) {
                is FakeLookupOutcome.Found -> {
                    acceptReceipt(pending, outcome.receipt, recoveredByLookup = true)
                    recovered += 1
                }
                FakeLookupOutcome.NotFound, FakeLookupOutcome.Offline -> Unit
            }
        }
        val postsDuring = transport.postSubmitCalls - postsBefore
        log("NETWORK_RESTORED:autoSubmitCount=$autoSubmitCount:posts=$postsDuring")
        return NetworkRestoreSummary(
            stillOffline = false,
            recoveredReceipts = recovered,
            autoSubmissionsPerformed = autoSubmitCount,
            postCallsDuringRestore = postsDuring,
        )
    }

    /**
     * Optional remote draft sync. Local-only mode rejects remote overwrite. Approved mode updates cleanly
     * only when baseVersion matches; on baseVersion mismatch keeps BOTH local and server drafts separately.
     */
    fun applyRemoteDraftSnapshot(
        remote: RemoteDraftCopy,
        approvedRemoteSync: Boolean = false,
        nowMs: Long = clock(),
    ): RemoteDraftApplyResult {
        require(remote.key.accountId == accountId) { "remote snapshot account mismatch" }
        val local = store.getDraft(remote.key)
        if (!approvedRemoteSync) {
            log("REMOTE_DRAFT_WRITE_REJECTED_LOCAL_ONLY:${remote.key.compositeId}")
            if (local != null) return RemoteDraftApplyResult.KeptLocalOnly(local)
            val seeded = RecoverableDraft(
                key = remote.key,
                code = "",
                cursorPosition = 0,
                localVersion = 1L,
                baseVersion = "unbased",
                currentVersionSubmissionCount = 0,
                updatedAtEpochMs = nowMs,
            )
            store.putDraft(seeded)
            return RemoteDraftApplyResult.KeptLocalOnly(seeded)
        }
        if (local == null) {
            val fresh = RecoverableDraft(
                key = remote.key,
                code = remote.code,
                cursorPosition = remote.code.length,
                localVersion = 1L,
                baseVersion = remote.baseVersion,
                currentVersionSubmissionCount = 0,
                updatedAtEpochMs = nowMs,
            )
            store.putDraft(fresh)
            return RemoteDraftApplyResult.UpdatedClean(fresh)
        }
        if (local.code == remote.code && local.baseVersion == remote.baseVersion) {
            return RemoteDraftApplyResult.UpdatedClean(local)
        }
        if (local.baseVersion != remote.baseVersion || local.code != remote.code) {
            val conflict = DraftVersionConflict(
                key = remote.key,
                localDraft = local.copy(), // local draft untouched in store: NO overwrite, NO merge
                remoteDraft = remote.copy(),
                detectedAtEpochMs = nowMs,
            )
            store.putConflict(conflict)
            log("DRAFT_BASE_VERSION_CONFLICT:${remote.key.compositeId}:localKept=true")
            return RemoteDraftApplyResult.ConflictKeptBoth(conflict)
        }
        return RemoteDraftApplyResult.UpdatedClean(local)
    }
}
