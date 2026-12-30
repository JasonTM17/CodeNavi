package dev.codenavi.app.core.sync

import java.nio.charset.StandardCharsets
import java.security.MessageDigest

/**
 * Pure-Kotlin offline draft + submission receipt recovery state machine (TC-12).
 *
 * Scope: local draft persistence separated from network send, write-ahead pending operation intent,
 * lookup-before-send by operationId and payload fingerprint, server 409 conflict semantics on opId reuse
 * with different content, never auto-submitting a newer local draft on reconnect, two-version conflict
 * keeping both local and server copies independently, and strict account isolation.
 * Zero Android framework imports; transport below is an in-memory deterministic fake server.
 */
data class DraftSyncKey(
    val accountId: String,
    val problemId: Int,
    val revisionId: String,
    val runtimeId: String,
) {
    init {
        require(accountId.isNotBlank()) { "accountId must not be blank" }
        require(problemId > 0) { "problemId must be positive" }
    }

    val compositeId: String get() = "$accountId|$problemId|$revisionId|$runtimeId"
}

data class RecoverableDraft(
    val key: DraftSyncKey,
    val code: String,
    val cursorPosition: Int,
    val localVersion: Long,
    val baseVersion: String,
    val currentVersionSubmissionCount: Int,
    val updatedAtEpochMs: Long,
)

data class DraftSubmissionReceipt(
    val receiptId: String,
    val operationId: String,
    val idempotencyKey: String,
    val accountId: String,
    val key: DraftSyncKey,
    val localVersion: Long,
    val baseVersion: String,
    val codeSnapshot: String,
    val payloadFingerprint: String,
    val serverRecordId: String,
    val issuedAtServerMs: Long,
) {
    init {
        require(key.accountId == accountId) { "receipt accountId must match draft key accountId" }
    }
}

enum class PendingOpStatus(val wire: String) {
    SEND_INTENT_PERSISTED("send_intent_persisted"),
    IN_FLIGHT_UNKNOWN("in_flight_unknown"),
    RESOLVED_RECEIPT("resolved_receipt"),
}

data class PendingReceiptOperation(
    val operationId: String,
    val idempotencyKey: String,
    val accountId: String,
    val key: DraftSyncKey,
    val localVersion: Long,
    val baseVersion: String,
    val codeSnapshot: String,
    val payloadFingerprint: String,
    val status: PendingOpStatus,
    val createdAtEpochMs: Long,
)

data class RemoteDraftCopy(
    val key: DraftSyncKey,
    val code: String,
    val version: Long,
    val baseVersion: String,
)

data class DraftVersionConflict(
    val key: DraftSyncKey,
    val localDraft: RecoverableDraft,
    val remoteDraft: RemoteDraftCopy,
    val detectedAtEpochMs: Long,
)

/** Account-scoped persistence port. Implementations never return another account's rows. */
interface DraftSyncStore {
    fun putDraft(draft: RecoverableDraft)
    fun getDraft(key: DraftSyncKey): RecoverableDraft?
    fun listDrafts(accountId: String): List<RecoverableDraft>

    fun putPending(op: PendingReceiptOperation)
    fun getPending(accountId: String, operationId: String): PendingReceiptOperation?
    fun listPending(accountId: String): List<PendingReceiptOperation>

    /** Idempotent by (accountId, receiptId) and (accountId, operationId); never mutates stored snapshot. */
    fun putReceipt(receipt: DraftSubmissionReceipt)
    fun listReceipts(accountId: String): List<DraftSubmissionReceipt>

    fun putConflict(conflict: DraftVersionConflict)
    fun getConflict(key: DraftSyncKey): DraftVersionConflict?
    fun listConflicts(accountId: String): List<DraftVersionConflict>

    fun close()
}

fun receiptFingerprintSha256(parts: List<String>): String {
    // Length-prefixed canonical framing: safe against CRLF, VT, pipe and multi-line delimiter collisions.
    val framed = buildString {
        for (p in parts) {
            val bytes = p.toByteArray(StandardCharsets.UTF_8)
            append(bytes.size).append(':').append(p)
        }
    }
    return sha256HexUtf8(framed)
}

fun sha256HexUtf8(value: String): String =
    MessageDigest.getInstance("SHA-256").digest(value.toByteArray(StandardCharsets.UTF_8))
        .joinToString("") { b -> "%02x".format(b.toInt() and 0xff) }

fun draftPayloadFingerprint(key: DraftSyncKey, code: String): String =
    receiptFingerprintSha256(listOf(key.problemId.toString(), key.revisionId, key.runtimeId, code))
