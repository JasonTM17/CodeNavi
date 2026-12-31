package dev.codenavi.app.feature.learning

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull

/**
 * Pure Kotlin domain model for Phase 79 (TC-79) on the `fake-transport-contract`.
 *
 * Scope: IntentStore write-ahead persistence, state machine, idempotent retry after receipt lookup
 * and deadline/permission guards on a fake transport. Room on Android device and the real Spring /
 * Node submission services are NOT_RUN in this phase (real business rerun belongs to Phase 13).
 */
const val OFFLINE_LEDGER_CONTRACT_LABEL: String = "fake-transport-contract"
const val DEFAULT_LOCAL_ACCOUNT_ID: String = "local"

enum class LedgerStatus(val wire: String) {
    LOCAL_QUEUED("local_queued"),
    IN_FLIGHT_UNKNOWN("in_flight_unknown"),
    UNKNOWN_PENDING_RECONCILE("unknown_pending_reconcile"),
    ACCEPTED("accepted"),
    TERMINAL("terminal"),
    EXPIRED_NOT_SUBMITTED("expired_not_submitted"),
    REJECTED_TERMINAL("rejected_terminal");

    val isConfirmed: Boolean get() = this == ACCEPTED || this == TERMINAL
    val isTerminalOutcome: Boolean
        get() = isConfirmed || this == EXPIRED_NOT_SUBMITTED || this == REJECTED_TERMINAL
}

data class StoredReceipt(
    val receiptId: String,
    val idempotencyKey: String,
    val codeSnapshot: String,
    val finalized: Boolean,
    val issuedAtServerMs: Long,
)

data class PendingIntentRecord(
    val idempotencyKey: String,
    val accountId: String = DEFAULT_LOCAL_ACCOUNT_ID,
    val codeSnapshot: String,
    val contestId: String?,
    val deadlineServerMs: Long?,
    val status: LedgerStatus,
    val finalize: Boolean = true,
    val receiptId: String? = null,
    val finalizedReceipt: Boolean = false,
    val uiConfirmedCount: Int = 0,
    val sendAttempts: Int = 0,
    val lastAttemptMonotonicMs: Long = 0L,
    val rejectionCode: String? = null,
    val permissionBlocked: Boolean = false,
)

/** Persistent key/value store abstraction (implemented below with a shared disk-like map). */
interface IntentStore {
    fun write(key: String, value: ByteArray)
    fun read(key: String): ByteArray?
    fun keys(): Set<String>
    fun snapshotBytes(): Map<String, ByteArray>
    fun close()

    val isClosed: Boolean
}

/** Disk backing that survives simulated process death; closed handles reject further access. */
class InMemoryDiskBacking {
    val pages: MutableMap<String, ByteArray> = linkedMapOf()
}

class InMemoryDiskIntentStore(private val backing: InMemoryDiskBacking) : IntentStore {
    private var closed: Boolean = false
    override val isClosed: Boolean get() = closed

    private fun ensureOpen() {
        check(!closed) { "IntentStore is closed (process handle invalidated)" }
    }

    override fun write(key: String, value: ByteArray) {
        ensureOpen()
        backing.pages[key] = value.copyOf()
    }

    override fun read(key: String): ByteArray? {
        ensureOpen()
        return backing.pages[key]?.copyOf()
    }

    override fun keys(): Set<String> {
        ensureOpen()
        return backing.pages.keys.toSet()
    }

    override fun snapshotBytes(): Map<String, ByteArray> {
        ensureOpen()
        return backing.pages.mapValues { it.value.copyOf() }
    }

    override fun close() {
        closed = true
    }
}



sealed class TransportSendResult {
    data class Success(val receipt: StoredReceipt) : TransportSendResult()
    data object NetworkFailure : TransportSendResult()
    data object PermissionDenied : TransportSendResult()
    data class Rejected(
        val code: String,
        val httpStatus: Int? = null,
        val retryable: Boolean = false,
    ) : TransportSendResult()
}

sealed class ReceiptLookupResult {
    data class Found(val receipt: StoredReceipt) : ReceiptLookupResult()
    data object NotFound : ReceiptLookupResult()
    data object Offline : ReceiptLookupResult()
    data object Forbidden : ReceiptLookupResult()
}

/**
 * Submit transport boundary for the offline intent ledger: send once per idempotency key, look the
 * receipt up before any retry, read the server clock for deadlines, and expose submit permission plus
 * connectivity so the ledger can queue instead of sending.
 */
interface IntentSubmitTransport {
    val offline: Boolean

    val submitPermissionGranted: Boolean

    fun submit(
        idempotencyKey: String,
        codeSnapshot: String,
        finalize: Boolean,
        deadlineServerMs: Long?,
    ): TransportSendResult

    fun lookupReceipt(idempotencyKey: String): ReceiptLookupResult

    fun queryServerNowMs(): Long?
}

sealed class SubmitOutcome {
    data class Confirmed(val record: PendingIntentRecord, val duplicateTapIgnored: Boolean = false) : SubmitOutcome()
    data class PendingUnknown(val record: PendingIntentRecord) : SubmitOutcome()
    data class QueuedOffline(val record: PendingIntentRecord) : SubmitOutcome()
    data class PermissionBlocked(val record: PendingIntentRecord) : SubmitOutcome()
    data class ExpiredNotSubmitted(val record: PendingIntentRecord) : SubmitOutcome()
    data class Rejected(val record: PendingIntentRecord?, val code: String) : SubmitOutcome()
}

data class ReconcileSummary(
    val stillOffline: Boolean,
    val receiptsRecovered: Int,
    val retriedSends: Int,
    val expiredNotSubmitted: Int,
    val permissionBlocked: Int,
)

/**
 * Offline intent state machine on the `fake-transport-contract` boundary.
 *
 * Production wiring is intentionally NOT connected to AppContainer or WorkManager yet: doing so
 * requires a Room DAO partitioned by accountId and a real SubmissionClient-backed
 * IntentSubmitTransport. Never wire InMemoryDiskIntentStore or InMemorySubmitTransport into runtime.
 */
class OfflineIntentLedger(
    private val store: IntentStore,
    private val transport: IntentSubmitTransport,
    private val clock: LearningClock,
    private val localOnlyMode: Boolean = true,
    val eventLog: MutableList<String> = mutableListOf(),
    private val maxAttempts: Int = 5,
    private val backoffBaseMs: Long = 1_000L,
    private val backoffMaxMs: Long = 60_000L,
) {
    init {
        require(maxAttempts > 0) { "maxAttempts must be positive" }
        require(backoffBaseMs >= 0L) { "backoffBaseMs must not be negative" }
        require(backoffMaxMs >= backoffBaseMs) { "backoffMaxMs must be >= backoffBaseMs" }
    }

    private val records: LinkedHashMap<String, PendingIntentRecord> = linkedMapOf()
    private val receiptsCache: MutableMap<String, StoredReceipt> = linkedMapOf()
    var lastActivityMonotonicMs: Long = clock.elapsedMonotonicMs()
        private set

    init {
        for (k in store.keys().filter { it.startsWith(INTENT_PREFIX) }.sorted()) {
            val raw = store.read(k) ?: continue
            val rec = decodeRecord(String(raw, Charsets.UTF_8))
            records[rec.idempotencyKey] = rec
        }
        for (k in store.keys().filter { it.startsWith(RECEIPT_PREFIX) }.sorted()) {
            val raw = store.read(k) ?: continue
            val rcpt = decodeReceipt(String(raw, Charsets.UTF_8))
            receiptsCache[rcpt.idempotencyKey] = rcpt
        }
    }

    fun recordFor(idempotencyKey: String): PendingIntentRecord? = records[idempotencyKey]

    fun persistedRecordFor(idempotencyKey: String): PendingIntentRecord? {
        val raw = store.read("$INTENT_PREFIX$idempotencyKey") ?: return null
        return decodeRecord(String(raw, Charsets.UTF_8))
    }

    fun draftText(idempotencyKey: String): String? = records[idempotencyKey]?.codeSnapshot

    fun actionSubmit(
        idempotencyKey: String,
        code: String,
        deadlineServerMs: Long? = null,
        contestId: String? = null,
        finalize: Boolean = true,
        accountId: String = DEFAULT_LOCAL_ACCOUNT_ID,
    ): SubmitOutcome {
        require(accountId.isNotBlank()) { "accountId must not be blank" }
        val existing = records[idempotencyKey]
        if (existing != null) {
            when (existing.status) {
                LedgerStatus.ACCEPTED, LedgerStatus.TERMINAL ->
                    return SubmitOutcome.Confirmed(existing, duplicateTapIgnored = true)
                LedgerStatus.EXPIRED_NOT_SUBMITTED -> return SubmitOutcome.ExpiredNotSubmitted(existing)
                LedgerStatus.REJECTED_TERMINAL ->
                    return SubmitOutcome.Rejected(existing, existing.rejectionCode ?: "REJECTED_TERMINAL")
                else -> Unit
            }
            // Same intent key pressed again: reconcile path (lookup before retry), never blind resend.
            return reconcileSingle(existing.idempotencyKey)
        }

        val created = PendingIntentRecord(
            idempotencyKey = idempotencyKey,
            accountId = accountId,
            codeSnapshot = code,
            contestId = contestId,
            deadlineServerMs = deadlineServerMs,
            status = LedgerStatus.LOCAL_QUEUED,
            finalize = finalize,
        )
        persistRecord(created, logPersistIntent = true)

        if (transport.offline) {
            val queued = created.copy(status = LedgerStatus.UNKNOWN_PENDING_RECONCILE)
            persistRecord(queued, logPersistIntent = false)
            eventLog.add("mark_pending_offline:$idempotencyKey")
            return SubmitOutcome.QueuedOffline(queued)
        }
        return performNetworkSend(created, isRetry = false)
    }

    fun retryByUser(idempotencyKey: String): SubmitOutcome {
        val rec = records[idempotencyKey] ?: return SubmitOutcome.Rejected(null, "NOT_FOUND")
        return reconcileSingle(idempotencyKey)
    }

    fun reconcile(): ReconcileSummary {
        val serverNow = transport.queryServerNowMs()
        if (serverNow == null) {
            return ReconcileSummary(
                stillOffline = true,
                receiptsRecovered = 0,
                retriedSends = 0,
                expiredNotSubmitted = 0,
                permissionBlocked = 0,
            )
        }
        var recovered = 0
        var retried = 0
        var expired = 0
        var blocked = 0
        val snapshot = records.values.toList()
        for (rec in snapshot) {
            // Terminal outcomes (confirmed, expired, permanent 4xx) are never retried or re-queried.
            if (rec.status.isTerminalOutcome) continue
            val beforeSends = countEvents("network_send")
            val outcome = reconcileSingle(rec.idempotencyKey, knownServerNowMs = serverNow)
            val afterSends = countEvents("network_send")
            when (outcome) {
                is SubmitOutcome.Confirmed -> recovered += 1
                is SubmitOutcome.ExpiredNotSubmitted -> expired += 1
                is SubmitOutcome.PermissionBlocked -> blocked += 1
                else -> Unit
            }
            retried += (afterSends - beforeSends)
        }
        return ReconcileSummary(
            stillOffline = false,
            receiptsRecovered = recovered,
            retriedSends = retried,
            expiredNotSubmitted = expired,
            permissionBlocked = blocked,
        )
    }

    private fun reconcileSingle(
        idempotencyKey: String,
        knownServerNowMs: Long? = null,
    ): SubmitOutcome {
        val current = records[idempotencyKey] ?: return SubmitOutcome.Rejected(null, "NOT_FOUND")
        when (current.status) {
            LedgerStatus.ACCEPTED, LedgerStatus.TERMINAL ->
                return SubmitOutcome.Confirmed(current, duplicateTapIgnored = true)
            LedgerStatus.EXPIRED_NOT_SUBMITTED -> return SubmitOutcome.ExpiredNotSubmitted(current)
            LedgerStatus.REJECTED_TERMINAL ->
                return SubmitOutcome.Rejected(current, current.rejectionCode ?: "REJECTED_TERMINAL")
            else -> Unit
        }
        if (transport.offline) return SubmitOutcome.QueuedOffline(current)

        val serverNow = knownServerNowMs ?: transport.queryServerNowMs()
        if (serverNow == null) return SubmitOutcome.QueuedOffline(current)

        // Quyền trước: không gửi lại nếu đã mất quyền nộp.
        if (!transport.submitPermissionGranted) {
            val blocked = current.copy(status = LedgerStatus.UNKNOWN_PENDING_RECONCILE, permissionBlocked = true)
            persistRecord(blocked, logPersistIntent = false)
            return SubmitOutcome.PermissionBlocked(blocked)
        }

        // Luôn tra biên nhận theo idempotencyKey trước khi cho phép gửi lại.
        eventLog.add("query_receipt_before_retry:$idempotencyKey")
        when (val lookup = transport.lookupReceipt(idempotencyKey)) {
            is ReceiptLookupResult.Found -> return acceptReceipt(current, lookup.receipt)
            ReceiptLookupResult.Forbidden -> {
                val blocked = current.copy(status = LedgerStatus.UNKNOWN_PENDING_RECONCILE, permissionBlocked = true)
                persistRecord(blocked, logPersistIntent = false)
                return SubmitOutcome.PermissionBlocked(blocked)
            }
            ReceiptLookupResult.Offline -> return SubmitOutcome.QueuedOffline(current)
            ReceiptLookupResult.NotFound -> Unit
        }

        // Chưa có biên nhận: kiểm hạn theo giờ máy chủ; quá hạn thì tuyệt đối không tự nộp mới.
        val deadline = current.deadlineServerMs
        if (deadline != null && serverNow >= deadline) {
            val expiredRec = current.copy(
                status = LedgerStatus.EXPIRED_NOT_SUBMITTED,
                permissionBlocked = false,
            )
            persistRecord(expiredRec, logPersistIntent = false)
            eventLog.add("mark_expired_not_submitted:$idempotencyKey")
            return SubmitOutcome.ExpiredNotSubmitted(expiredRec)
        }

        // Bounded automatic retries: cap total attempts and honor exponential backoff before resend.
        if (current.sendAttempts >= maxAttempts) {
            eventLog.add("retry_max_attempts_reached:$idempotencyKey")
            return SubmitOutcome.PendingUnknown(current)
        }
        val backoffMs = backoffDelayMs(current.sendAttempts)
        val elapsedSinceAttempt = clock.elapsedMonotonicMs() - current.lastAttemptMonotonicMs
        if (current.sendAttempts > 0 && current.lastAttemptMonotonicMs > 0L &&
            elapsedSinceAttempt >= 0L && elapsedSinceAttempt < backoffMs
        ) {
            eventLog.add("retry_backoff_active:$idempotencyKey")
            return SubmitOutcome.PendingUnknown(current)
        }

        return performNetworkSend(current.copy(permissionBlocked = false), isRetry = true)
    }

    private fun backoffDelayMs(sendAttemptsSoFar: Int): Long {
        if (sendAttemptsSoFar <= 0 || backoffBaseMs <= 0L) return 0L
        val exponent = (sendAttemptsSoFar - 1).coerceIn(0, 20)
        val delay = backoffBaseMs shl exponent
        return if (delay <= 0L) backoffMaxMs else minOf(backoffMaxMs, delay)
    }

    private fun performNetworkSend(
        rec: PendingIntentRecord,
        isRetry: Boolean,
    ): SubmitOutcome {
        if (isRetry) {
            // Mechanical invariant: a retry send must be preceded by query_receipt_before_retry.
            val keySuffix = ":${rec.idempotencyKey}"
            val lastSendIdx = eventLog.indexOfLast { it.startsWith("network_send") }
            val lastQueryIdx = eventLog.indexOfLast { it == "query_receipt_before_retry$keySuffix" }
            check(lastQueryIdx > lastSendIdx) { "Retry send attempted without prior receipt query" }
        }
        val inFlight = rec.copy(
            status = LedgerStatus.IN_FLIGHT_UNKNOWN,
            sendAttempts = rec.sendAttempts + 1,
            lastAttemptMonotonicMs = clock.elapsedMonotonicMs(),
        )
        persistRecord(inFlight, logPersistIntent = false)
        eventLog.add("network_send:${rec.idempotencyKey}#${inFlight.sendAttempts}")
        return when (val result = transport.submit(rec.idempotencyKey, rec.codeSnapshot, rec.finalize, rec.deadlineServerMs)) {
            is TransportSendResult.NetworkFailure -> {
                val unknown = inFlight.copy(status = LedgerStatus.UNKNOWN_PENDING_RECONCILE)
                persistRecord(unknown, logPersistIntent = false)
                eventLog.add("network_response_lost:${rec.idempotencyKey}")
                SubmitOutcome.PendingUnknown(unknown)
            }
            TransportSendResult.PermissionDenied -> {
                val blocked = inFlight.copy(status = LedgerStatus.UNKNOWN_PENDING_RECONCILE, permissionBlocked = true)
                persistRecord(blocked, logPersistIntent = false)
                SubmitOutcome.PermissionBlocked(blocked)
            }
            is TransportSendResult.Rejected -> {
                val status = rejectionStatus(result)
                val rejected = inFlight.copy(
                    status = status,
                    rejectionCode = if (status == LedgerStatus.REJECTED_TERMINAL) result.code else null,
                )
                persistRecord(rejected, logPersistIntent = false)
                if (status == LedgerStatus.EXPIRED_NOT_SUBMITTED) SubmitOutcome.ExpiredNotSubmitted(rejected)
                else SubmitOutcome.Rejected(rejected, result.code)
            }
            is TransportSendResult.Success -> acceptReceipt(inFlight, result.receipt)
        }
    }

    private fun rejectionStatus(result: TransportSendResult.Rejected): LedgerStatus {
        if (result.code == "CONTEST_CLOSED") return LedgerStatus.EXPIRED_NOT_SUBMITTED
        if (result.retryable) return LedgerStatus.UNKNOWN_PENDING_RECONCILE
        val http = result.httpStatus
        if (http != null && (http == 408 || http == 429 || http >= 500)) {
            return LedgerStatus.UNKNOWN_PENDING_RECONCILE
        }
        // Permanent 4xx (or an unqualified rejection) must stop auto-retry immediately.
        if (http == null || http in 400..499) return LedgerStatus.REJECTED_TERMINAL
        return LedgerStatus.UNKNOWN_PENDING_RECONCILE
    }

    private fun acceptReceipt(current: PendingIntentRecord, receipt: StoredReceipt): SubmitOutcome {
        val persistedReceipt = loadPersistedReceipt(current.idempotencyKey)
        val effectiveExisting = persistedReceipt ?: receiptsCache[current.idempotencyKey]
        if ((current.receiptId != null && current.receiptId != receipt.receiptId) ||
            (effectiveExisting != null && effectiveExisting.receiptId != receipt.receiptId)
        ) {
            eventLog.add("receipt_conflict:${current.idempotencyKey}")
            return SubmitOutcome.Rejected(current, "RECEIPT_CONFLICT")
        }

        // persist_receipt strictly after response received and before ui_mark_confirmed.
        store.write("$RECEIPT_PREFIX${current.idempotencyKey}", encodeReceipt(receipt).toByteArray(Charsets.UTF_8))
        receiptsCache[current.idempotencyKey] = receipt
        eventLog.add("persist_receipt:${current.idempotencyKey}")

        if (current.uiConfirmedCount > 0 || current.status.isConfirmed) {
            // Confirmed state never regresses or re-confirms on repeated response.
            return SubmitOutcome.Confirmed(current.copy(receiptId = receipt.receiptId), duplicateTapIgnored = true)
        }

        val confirmed = current.copy(
            status = if (receipt.finalized) LedgerStatus.TERMINAL else LedgerStatus.ACCEPTED,
            receiptId = receipt.receiptId,
            finalizedReceipt = receipt.finalized,
            uiConfirmedCount = current.uiConfirmedCount + 1,
            permissionBlocked = false,
        )
        persistRecord(confirmed, logPersistIntent = false)
        eventLog.add("ui_mark_confirmed:${current.idempotencyKey}")
        return SubmitOutcome.Confirmed(confirmed)
    }

    /** Local-only draft storage: two independent local stores never overwrite each other remotely. */
    fun saveLocalDraft(draftId: String, text: String) {
        store.write("$DRAFT_PREFIX$draftId", text.toByteArray(Charsets.UTF_8))
    }

    fun readLocalDraft(draftId: String): String? = store.read("$DRAFT_PREFIX$draftId")?.toString(Charsets.UTF_8)

    fun applyRemoteDraftWrite(draftId: String, text: String, approvedRemoteSync: Boolean = false): Boolean {
        if (localOnlyMode && !approvedRemoteSync) {
            eventLog.add("remote_draft_write_rejected:$draftId")
            return false
        }
        saveLocalDraft(draftId, text)
        return true
    }

    private fun countEvents(prefix: String): Int = eventLog.count { it.startsWith(prefix) }

    private fun persistRecord(rec: PendingIntentRecord, logPersistIntent: Boolean) {
        lastActivityMonotonicMs = clock.elapsedMonotonicMs()
        store.write("$INTENT_PREFIX${rec.idempotencyKey}", encodeRecord(rec).toByteArray(Charsets.UTF_8))
        records[rec.idempotencyKey] = rec
        if (logPersistIntent) {
            // persist_intent must precede the first network_send for this intent.
            val keySuffix = ":${rec.idempotencyKey}"
            val alreadySent = eventLog.any { it.startsWith("network_send$keySuffix") }
            check(!alreadySent) { "persist_intent arrived after network_send" }
            eventLog.add("persist_intent$keySuffix")
        }
    }

    private fun loadPersistedReceipt(key: String): StoredReceipt? {
        val raw = store.read("$RECEIPT_PREFIX$key") ?: return null
        return decodeReceipt(String(raw, Charsets.UTF_8))
    }

    companion object {
        private const val INTENT_PREFIX = "intent:"
        private const val RECEIPT_PREFIX = "receipt:"
        private const val DRAFT_PREFIX = "draft:"
        private val json = Json { ignoreUnknownKeys = true }

        private fun encodeRecord(rec: PendingIntentRecord): String = buildJsonObject {
            put("idempotencyKey", JsonPrimitive(rec.idempotencyKey))
            put("accountId", JsonPrimitive(rec.accountId))
            put("codeSnapshot", JsonPrimitive(rec.codeSnapshot))
            put("contestId", rec.contestId?.let { JsonPrimitive(it) } ?: JsonNull)
            put("deadlineServerMs", rec.deadlineServerMs?.let { JsonPrimitive(it) } ?: JsonNull)
            put("status", JsonPrimitive(rec.status.wire))
            put("finalize", JsonPrimitive(rec.finalize))
            put("receiptId", rec.receiptId?.let { JsonPrimitive(it) } ?: JsonNull)
            put("finalizedReceipt", JsonPrimitive(rec.finalizedReceipt))
            put("uiConfirmedCount", JsonPrimitive(rec.uiConfirmedCount))
            put("sendAttempts", JsonPrimitive(rec.sendAttempts))
            put("lastAttemptMonotonicMs", JsonPrimitive(rec.lastAttemptMonotonicMs))
            put("rejectionCode", rec.rejectionCode?.let { JsonPrimitive(it) } ?: JsonNull)
            put("permissionBlocked", JsonPrimitive(rec.permissionBlocked))
        }.toString()

        private fun decodeRecord(text: String): PendingIntentRecord {
            val obj: JsonObject = json.parseToJsonElement(text).jsonObject
            val statusWire = obj.getValue("status").jsonPrimitive.content
            val status = LedgerStatus.entries.first { it.wire == statusWire }
            return PendingIntentRecord(
                idempotencyKey = obj.getValue("idempotencyKey").jsonPrimitive.content,
                accountId = (obj["accountId"] as? JsonPrimitive)?.contentOrNull ?: DEFAULT_LOCAL_ACCOUNT_ID,
                codeSnapshot = obj.getValue("codeSnapshot").jsonPrimitive.content,
                contestId = (obj["contestId"] as? JsonPrimitive)?.contentOrNull,
                deadlineServerMs = (obj["deadlineServerMs"] as? JsonPrimitive)?.longOrNull,
                status = status,
                finalize = obj["finalize"]?.jsonPrimitive?.booleanOrNull ?: true,
                receiptId = (obj["receiptId"] as? JsonPrimitive)?.contentOrNull,
                finalizedReceipt = obj["finalizedReceipt"]?.jsonPrimitive?.booleanOrNull ?: false,
                uiConfirmedCount = obj["uiConfirmedCount"]?.jsonPrimitive?.content?.toIntOrNull() ?: 0,
                sendAttempts = obj["sendAttempts"]?.jsonPrimitive?.content?.toIntOrNull() ?: 0,
                lastAttemptMonotonicMs = obj["lastAttemptMonotonicMs"]?.jsonPrimitive?.longOrNull ?: 0L,
                rejectionCode = (obj["rejectionCode"] as? JsonPrimitive)?.contentOrNull,
                permissionBlocked = obj["permissionBlocked"]?.jsonPrimitive?.booleanOrNull ?: false,
            )
        }

        private fun encodeReceipt(r: StoredReceipt): String = buildJsonObject {
            put("receiptId", JsonPrimitive(r.receiptId))
            put("idempotencyKey", JsonPrimitive(r.idempotencyKey))
            put("codeSnapshot", JsonPrimitive(r.codeSnapshot))
            put("finalized", JsonPrimitive(r.finalized))
            put("issuedAtServerMs", JsonPrimitive(r.issuedAtServerMs))
        }.toString()

        private fun decodeReceipt(text: String): StoredReceipt {
            val obj = json.parseToJsonElement(text).jsonObject
            return StoredReceipt(
                receiptId = obj.getValue("receiptId").jsonPrimitive.content,
                idempotencyKey = obj.getValue("idempotencyKey").jsonPrimitive.content,
                codeSnapshot = obj.getValue("codeSnapshot").jsonPrimitive.content,
                finalized = obj.getValue("finalized").jsonPrimitive.booleanOrNull ?: false,
                issuedAtServerMs = obj.getValue("issuedAtServerMs").jsonPrimitive.longOrNull ?: 0L,
            )
        }
    }
}
