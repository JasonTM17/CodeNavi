package dev.codenavi.app.core.sync

import java.io.File
import java.io.FileOutputStream
import java.nio.charset.StandardCharsets
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import java.util.UUID
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull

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

class InMemoryDraftSyncStore : DraftSyncStore {
    private val lock = Any()
    private val drafts = linkedMapOf<String, RecoverableDraft>()
    private val pending = linkedMapOf<String, PendingReceiptOperation>()
    private val receipts = linkedMapOf<String, DraftSubmissionReceipt>()
    private val conflicts = linkedMapOf<String, DraftVersionConflict>()
    private var closed = false

    private fun ensureOpen() = check(!closed) { "DraftSyncStore is closed" }

    override fun putDraft(draft: RecoverableDraft) = synchronized(lock) {
        ensureOpen()
        drafts[draft.key.compositeId] = draft.copy()
    }

    override fun getDraft(key: DraftSyncKey): RecoverableDraft? = synchronized(lock) {
        ensureOpen()
        drafts[key.compositeId]?.copy()
    }

    override fun listDrafts(accountId: String): List<RecoverableDraft> = synchronized(lock) {
        ensureOpen()
        drafts.values.filter { it.key.accountId == accountId }.map { it.copy() }.sortedBy { it.key.compositeId }
    }

    override fun putPending(op: PendingReceiptOperation) = synchronized(lock) {
        ensureOpen()
        pending["${op.accountId}|${op.operationId}"] = op.copy()
    }

    override fun getPending(accountId: String, operationId: String): PendingReceiptOperation? = synchronized(lock) {
        ensureOpen()
        pending["$accountId|$operationId"]?.copy()
    }

    override fun listPending(accountId: String): List<PendingReceiptOperation> = synchronized(lock) {
        ensureOpen()
        pending.values.filter { it.accountId == accountId }.map { it.copy() }
            .sortedBy { it.createdAtEpochMs }
    }

    override fun putReceipt(receipt: DraftSubmissionReceipt) = synchronized(lock) {
        ensureOpen()
        val byReceiptId = receipts["${receipt.accountId}|${receipt.receiptId}"]
        val byOpId = receipts.values.firstOrNull {
            it.accountId == receipt.accountId && it.operationId == receipt.operationId
        }
        val existing = byReceiptId ?: byOpId
        if (existing != null) {
            require(existing.codeSnapshot == receipt.codeSnapshot && existing.payloadFingerprint == receipt.payloadFingerprint) {
                "Receipt snapshot is immutable: refusing to overwrite receiptId=${existing.receiptId}"
            }
            return@synchronized
        }
        receipts["${receipt.accountId}|${receipt.receiptId}"] = receipt.copy()
    }

    override fun listReceipts(accountId: String): List<DraftSubmissionReceipt> = synchronized(lock) {
        ensureOpen()
        receipts.values.filter { it.accountId == accountId }.map { it.copy() }.sortedBy { it.issuedAtServerMs }
    }

    override fun putConflict(conflict: DraftVersionConflict) = synchronized(lock) {
        ensureOpen()
        conflicts[conflict.key.compositeId] = conflict.copy()
    }

    override fun getConflict(key: DraftSyncKey): DraftVersionConflict? = synchronized(lock) {
        ensureOpen()
        conflicts[key.compositeId]?.copy()
    }

    override fun listConflicts(accountId: String): List<DraftVersionConflict> = synchronized(lock) {
        ensureOpen()
        conflicts.values.filter { it.key.accountId == accountId }.map { it.copy() }
    }

    override fun close() {
        closed = true
    }
}

/**
 * Real file-backed JSON store: every mutation writes UTF-8 bytes to a temp file, fsyncs and atomically
 * renames over the target file. Reopening constructs a fresh instance reading only bytes on disk.
 */
class FileBackedDraftSyncStore(private val file: File) : DraftSyncStore {
    private val lock = Any()
    private var closed = false

    private val drafts = linkedMapOf<String, RecoverableDraft>()
    private val pending = linkedMapOf<String, PendingReceiptOperation>()
    private val receipts = linkedMapOf<String, DraftSubmissionReceipt>()
    private val conflicts = linkedMapOf<String, DraftVersionConflict>()

    private val json = Json { prettyPrint = false; encodeDefaults = true }

    init {
        file.parentFile?.mkdirs()
        if (file.isFile && file.length() > 0L) {
            val root = json.parseToJsonElement(file.readText(Charsets.UTF_8)).jsonObject
            for (el in root["drafts"]?.jsonArray.orEmpty()) {
                val d = decodeDraft(el.jsonObject)
                drafts[d.key.compositeId] = d
            }
            for (el in root["pending"]?.jsonArray.orEmpty()) {
                val p = decodePending(el.jsonObject)
                pending["${p.accountId}|${p.operationId}"] = p
            }
            for (el in root["receipts"]?.jsonArray.orEmpty()) {
                val r = decodeReceipt(el.jsonObject)
                receipts["${r.accountId}|${r.receiptId}"] = r
            }
            for (el in root["conflicts"]?.jsonArray.orEmpty()) {
                val c = decodeConflict(el.jsonObject)
                conflicts[c.key.compositeId] = c
            }
        }
    }

    private fun JsonArray?.orEmpty(): List<JsonElement> = this ?: emptyList()

    private fun ensureOpen() = check(!closed) { "FileBackedDraftSyncStore is closed" }

    private fun flush() {
        ensureOpen()
        val root = buildJsonObjectCompat(
            "drafts" to JsonArray(drafts.values.map { encodeDraft(it) }),
            "pending" to JsonArray(pending.values.map { encodePending(it) }),
            "receipts" to JsonArray(receipts.values.map { encodeReceipt(it) }),
            "conflicts" to JsonArray(conflicts.values.map { encodeConflict(it) }),
        ).toString()
        val tmp = File(file.parentFile, "${file.name}.tmp")
        FileOutputStream(tmp).use { out ->
            out.write(root.toByteArray(StandardCharsets.UTF_8))
            out.fd.sync()
        }
        try {
            Files.move(tmp.toPath(), file.toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
        } catch (_: AtomicMoveNotSupportedException) {
            Files.move(tmp.toPath(), file.toPath(), StandardCopyOption.REPLACE_EXISTING)
        }
    }

    private fun buildJsonObjectCompat(vararg pairs: Pair<String, JsonElement>): JsonObject =
        JsonObject(linkedMapOf(*pairs))

    override fun putDraft(draft: RecoverableDraft) = synchronized(lock) {
        ensureOpen()
        drafts[draft.key.compositeId] = draft.copy()
        flush()
    }

    override fun getDraft(key: DraftSyncKey): RecoverableDraft? = synchronized(lock) {
        ensureOpen()
        drafts[key.compositeId]?.copy()
    }

    override fun listDrafts(accountId: String): List<RecoverableDraft> = synchronized(lock) {
        ensureOpen()
        drafts.values.filter { it.key.accountId == accountId }.map { it.copy() }.sortedBy { it.key.compositeId }
    }

    override fun putPending(op: PendingReceiptOperation) = synchronized(lock) {
        ensureOpen()
        pending["${op.accountId}|${op.operationId}"] = op.copy()
        flush()
    }

    override fun getPending(accountId: String, operationId: String): PendingReceiptOperation? = synchronized(lock) {
        ensureOpen()
        pending["$accountId|$operationId"]?.copy()
    }

    override fun listPending(accountId: String): List<PendingReceiptOperation> = synchronized(lock) {
        ensureOpen()
        pending.values.filter { it.accountId == accountId }.map { it.copy() }.sortedBy { it.createdAtEpochMs }
    }

    override fun putReceipt(receipt: DraftSubmissionReceipt) = synchronized(lock) {
        ensureOpen()
        val byReceiptId = receipts["${receipt.accountId}|${receipt.receiptId}"]
        val byOpId = receipts.values.firstOrNull {
            it.accountId == receipt.accountId && it.operationId == receipt.operationId
        }
        val existing = byReceiptId ?: byOpId
        if (existing != null) {
            require(existing.codeSnapshot == receipt.codeSnapshot && existing.payloadFingerprint == receipt.payloadFingerprint) {
                "Receipt snapshot is immutable: refusing to overwrite receiptId=${existing.receiptId}"
            }
            return@synchronized
        }
        receipts["${receipt.accountId}|${receipt.receiptId}"] = receipt.copy()
        flush()
    }

    override fun listReceipts(accountId: String): List<DraftSubmissionReceipt> = synchronized(lock) {
        ensureOpen()
        receipts.values.filter { it.accountId == accountId }.map { it.copy() }.sortedBy { it.issuedAtServerMs }
    }

    override fun putConflict(conflict: DraftVersionConflict) = synchronized(lock) {
        ensureOpen()
        conflicts[conflict.key.compositeId] = conflict.copy()
        flush()
    }

    override fun getConflict(key: DraftSyncKey): DraftVersionConflict? = synchronized(lock) {
        ensureOpen()
        conflicts[key.compositeId]?.copy()
    }

    override fun listConflicts(accountId: String): List<DraftVersionConflict> = synchronized(lock) {
        ensureOpen()
        conflicts.values.filter { it.key.accountId == accountId }.map { it.copy() }
    }

    override fun close() {
        closed = true
    }

    companion object {
        private fun keyOf(obj: JsonObject): DraftSyncKey = DraftSyncKey(
            accountId = obj.getValue("accountId").jsonPrimitive.content,
            problemId = obj.getValue("problemId").jsonPrimitive.content.toInt(),
            revisionId = obj.getValue("revisionId").jsonPrimitive.content,
            runtimeId = obj.getValue("runtimeId").jsonPrimitive.content,
        )

        private fun keyJson(k: DraftSyncKey): JsonObject = JsonObject(
            linkedMapOf(
                "accountId" to JsonPrimitive(k.accountId),
                "problemId" to JsonPrimitive(k.problemId),
                "revisionId" to JsonPrimitive(k.revisionId),
                "runtimeId" to JsonPrimitive(k.runtimeId),
            ),
        )

        private fun encodeDraft(d: RecoverableDraft): JsonObject = JsonObject(
            linkedMapOf(
                "key" to keyJson(d.key),
                "code" to JsonPrimitive(d.code),
                "cursorPosition" to JsonPrimitive(d.cursorPosition),
                "localVersion" to JsonPrimitive(d.localVersion),
                "baseVersion" to JsonPrimitive(d.baseVersion),
                "currentVersionSubmissionCount" to JsonPrimitive(d.currentVersionSubmissionCount),
                "updatedAtEpochMs" to JsonPrimitive(d.updatedAtEpochMs),
            ),
        )

        private fun decodeDraft(o: JsonObject): RecoverableDraft = RecoverableDraft(
            key = keyOf(o.getValue("key").jsonObject),
            code = o.getValue("code").jsonPrimitive.content,
            cursorPosition = o.getValue("cursorPosition").jsonPrimitive.content.toInt(),
            localVersion = o.getValue("localVersion").jsonPrimitive.longOrNull ?: 0L,
            baseVersion = o.getValue("baseVersion").jsonPrimitive.content,
            currentVersionSubmissionCount = o.getValue("currentVersionSubmissionCount").jsonPrimitive.content.toInt(),
            updatedAtEpochMs = o.getValue("updatedAtEpochMs").jsonPrimitive.longOrNull ?: 0L,
        )

        private fun encodePending(p: PendingReceiptOperation): JsonObject = JsonObject(
            linkedMapOf(
                "operationId" to JsonPrimitive(p.operationId),
                "idempotencyKey" to JsonPrimitive(p.idempotencyKey),
                "accountId" to JsonPrimitive(p.accountId),
                "key" to keyJson(p.key),
                "localVersion" to JsonPrimitive(p.localVersion),
                "baseVersion" to JsonPrimitive(p.baseVersion),
                "codeSnapshot" to JsonPrimitive(p.codeSnapshot),
                "payloadFingerprint" to JsonPrimitive(p.payloadFingerprint),
                "status" to JsonPrimitive(p.status.wire),
                "createdAtEpochMs" to JsonPrimitive(p.createdAtEpochMs),
            ),
        )

        private fun decodePending(o: JsonObject): PendingReceiptOperation = PendingReceiptOperation(
            operationId = o.getValue("operationId").jsonPrimitive.content,
            idempotencyKey = o.getValue("idempotencyKey").jsonPrimitive.content,
            accountId = o.getValue("accountId").jsonPrimitive.content,
            key = keyOf(o.getValue("key").jsonObject),
            localVersion = o.getValue("localVersion").jsonPrimitive.longOrNull ?: 0L,
            baseVersion = o.getValue("baseVersion").jsonPrimitive.content,
            codeSnapshot = o.getValue("codeSnapshot").jsonPrimitive.content,
            payloadFingerprint = o.getValue("payloadFingerprint").jsonPrimitive.content,
            status = PendingOpStatus.entries.first { it.wire == o.getValue("status").jsonPrimitive.content },
            createdAtEpochMs = o.getValue("createdAtEpochMs").jsonPrimitive.longOrNull ?: 0L,
        )

        private fun encodeReceipt(r: DraftSubmissionReceipt): JsonObject = JsonObject(
            linkedMapOf(
                "receiptId" to JsonPrimitive(r.receiptId),
                "operationId" to JsonPrimitive(r.operationId),
                "idempotencyKey" to JsonPrimitive(r.idempotencyKey),
                "accountId" to JsonPrimitive(r.accountId),
                "key" to keyJson(r.key),
                "localVersion" to JsonPrimitive(r.localVersion),
                "baseVersion" to JsonPrimitive(r.baseVersion),
                "codeSnapshot" to JsonPrimitive(r.codeSnapshot),
                "payloadFingerprint" to JsonPrimitive(r.payloadFingerprint),
                "serverRecordId" to JsonPrimitive(r.serverRecordId),
                "issuedAtServerMs" to JsonPrimitive(r.issuedAtServerMs),
            ),
        )

        private fun decodeReceipt(o: JsonObject): DraftSubmissionReceipt = DraftSubmissionReceipt(
            receiptId = o.getValue("receiptId").jsonPrimitive.content,
            operationId = o.getValue("operationId").jsonPrimitive.content,
            idempotencyKey = o.getValue("idempotencyKey").jsonPrimitive.content,
            accountId = o.getValue("accountId").jsonPrimitive.content,
            key = keyOf(o.getValue("key").jsonObject),
            localVersion = o.getValue("localVersion").jsonPrimitive.longOrNull ?: 0L,
            baseVersion = o.getValue("baseVersion").jsonPrimitive.content,
            codeSnapshot = o.getValue("codeSnapshot").jsonPrimitive.content,
            payloadFingerprint = o.getValue("payloadFingerprint").jsonPrimitive.content,
            serverRecordId = o.getValue("serverRecordId").jsonPrimitive.content,
            issuedAtServerMs = o.getValue("issuedAtServerMs").jsonPrimitive.longOrNull ?: 0L,
        )

        private fun encodeConflict(c: DraftVersionConflict): JsonObject = JsonObject(
            linkedMapOf(
                "key" to keyJson(c.key),
                "localDraft" to encodeDraft(c.localDraft),
                "remoteCode" to JsonPrimitive(c.remoteDraft.code),
                "remoteVersion" to JsonPrimitive(c.remoteDraft.version),
                "remoteBaseVersion" to JsonPrimitive(c.remoteDraft.baseVersion),
                "detectedAtEpochMs" to JsonPrimitive(c.detectedAtEpochMs),
            ),
        )

        private fun decodeConflict(o: JsonObject): DraftVersionConflict {
            val local = decodeDraft(o.getValue("localDraft").jsonObject)
            val key = keyOf(o.getValue("key").jsonObject)
            return DraftVersionConflict(
                key = key,
                localDraft = local,
                remoteDraft = RemoteDraftCopy(
                    key = key,
                    code = o.getValue("remoteCode").jsonPrimitive.content,
                    version = o.getValue("remoteVersion").jsonPrimitive.longOrNull ?: 0L,
                    baseVersion = o.getValue("remoteBaseVersion").jsonPrimitive.content,
                ),
                detectedAtEpochMs = o.getValue("detectedAtEpochMs").jsonPrimitive.longOrNull ?: 0L,
            )
        }
    }
}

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
