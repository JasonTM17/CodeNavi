package dev.codenavi.app.core.sync

import java.io.File
import java.io.FileOutputStream
import java.nio.charset.StandardCharsets
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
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
 * Account-scoped stores for drafts, pending send intents, receipts and 409 conflict snapshots.
 * Both implementations copy rows in/out so callers can never mutate persisted state by reference.
 */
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
