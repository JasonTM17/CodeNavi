package dev.codenavi.app.core.sync

import androidx.room.Dao
import androidx.room.Database
import androidx.room.Entity
import androidx.room.Index
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.RoomDatabase

/**
 * Self-contained Room persistence for TC-12 draft/receipt recovery.
 * New standalone @Database (exportSchema = false so tracked app/schemas is untouched).
 * Tokens are never stored in Room; receipts store immutable code snapshots only.
 */
@Entity(tableName = "sync_drafts", primaryKeys = ["accountId", "problemId", "revisionId", "runtimeId"])
data class SyncDraftEntity(
    val accountId: String,
    val problemId: Int,
    val revisionId: String,
    val runtimeId: String,
    val code: String,
    val cursorPosition: Int,
    val localVersion: Long,
    val baseVersion: String,
    val currentVersionSubmissionCount: Int,
    val updatedAtEpochMs: Long,
)

@Entity(
    tableName = "sync_receipts",
    primaryKeys = ["accountId", "receiptId"],
    indices = [Index(value = ["accountId", "operationId"], unique = true)],
)
data class SyncReceiptEntity(
    val receiptId: String,
    val operationId: String,
    val idempotencyKey: String,
    val accountId: String,
    val problemId: Int,
    val revisionId: String,
    val runtimeId: String,
    val localVersion: Long,
    val baseVersion: String,
    val codeSnapshot: String,
    val payloadFingerprint: String,
    val serverRecordId: String,
    val issuedAtServerMs: Long,
)

@Entity(tableName = "sync_pending_operations", primaryKeys = ["accountId", "operationId"])
data class SyncPendingOperationEntity(
    val operationId: String,
    val idempotencyKey: String,
    val accountId: String,
    val problemId: Int,
    val revisionId: String,
    val runtimeId: String,
    val localVersion: Long,
    val baseVersion: String,
    val codeSnapshot: String,
    val payloadFingerprint: String,
    val status: String,
    val createdAtEpochMs: Long,
)

@Entity(tableName = "sync_draft_conflicts", primaryKeys = ["accountId", "problemId", "revisionId", "runtimeId"])
data class SyncDraftConflictEntity(
    val accountId: String,
    val problemId: Int,
    val revisionId: String,
    val runtimeId: String,
    val localCode: String,
    val localVersionSnapshot: Long,
    val localBaseVersion: String,
    val remoteCode: String,
    val remoteVersion: Long,
    val remoteBaseVersion: String,
    val detectedAtEpochMs: Long,
)

@Dao
interface SyncDraftDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    fun put(entity: SyncDraftEntity)

    @Query("SELECT * FROM sync_drafts WHERE accountId = :accountId AND problemId = :problemId AND revisionId = :revisionId AND runtimeId = :runtimeId LIMIT 1")
    fun get(accountId: String, problemId: Int, revisionId: String, runtimeId: String): SyncDraftEntity?

    @Query("SELECT * FROM sync_drafts WHERE accountId = :accountId ORDER BY problemId ASC, revisionId ASC, runtimeId ASC")
    fun listForAccount(accountId: String): List<SyncDraftEntity>
}

@Dao
interface SyncReceiptDao {
    @Insert(onConflict = OnConflictStrategy.IGNORE)
    fun insertIgnore(entity: SyncReceiptEntity): Long

    @Query("SELECT * FROM sync_receipts WHERE accountId = :accountId AND receiptId = :receiptId LIMIT 1")
    fun getByReceiptId(accountId: String, receiptId: String): SyncReceiptEntity?

    @Query("SELECT * FROM sync_receipts WHERE accountId = :accountId AND operationId = :operationId LIMIT 1")
    fun getByOperationId(accountId: String, operationId: String): SyncReceiptEntity?

    @Query("SELECT * FROM sync_receipts WHERE accountId = :accountId ORDER BY issuedAtServerMs ASC, receiptId ASC")
    fun listForAccount(accountId: String): List<SyncReceiptEntity>
}

@Dao
interface SyncPendingOperationDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    fun put(entity: SyncPendingOperationEntity)

    @Query("SELECT * FROM sync_pending_operations WHERE accountId = :accountId AND operationId = :operationId LIMIT 1")
    fun get(accountId: String, operationId: String): SyncPendingOperationEntity?

    @Query("SELECT * FROM sync_pending_operations WHERE accountId = :accountId ORDER BY createdAtEpochMs ASC, operationId ASC")
    fun listForAccount(accountId: String): List<SyncPendingOperationEntity>
}

@Dao
interface SyncDraftConflictDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    fun put(entity: SyncDraftConflictEntity)

    @Query("SELECT * FROM sync_draft_conflicts WHERE accountId = :accountId AND problemId = :problemId AND revisionId = :revisionId AND runtimeId = :runtimeId LIMIT 1")
    fun get(accountId: String, problemId: Int, revisionId: String, runtimeId: String): SyncDraftConflictEntity?

    @Query("SELECT * FROM sync_draft_conflicts WHERE accountId = :accountId")
    fun listForAccount(accountId: String): List<SyncDraftConflictEntity>
}

@Database(
    entities = [
        SyncDraftEntity::class,
        SyncReceiptEntity::class,
        SyncPendingOperationEntity::class,
        SyncDraftConflictEntity::class,
    ],
    version = 1,
    exportSchema = false,
)
abstract class DraftRecoveryDatabase : RoomDatabase() {
    abstract fun syncDraftDao(): SyncDraftDao
    abstract fun syncReceiptDao(): SyncReceiptDao
    abstract fun syncPendingOperationDao(): SyncPendingOperationDao
    abstract fun syncDraftConflictDao(): SyncDraftConflictDao
}

/** Blocking DAO adapter: safe with Room allowMainThreadQueries() in JVM/Robolectric tests. */
class RoomDraftRecoveryStore(private val db: DraftRecoveryDatabase) : DraftSyncStore {
    override fun putDraft(draft: RecoverableDraft) {
        db.syncDraftDao().put(draft.toEntity())
    }

    override fun getDraft(key: DraftSyncKey): RecoverableDraft? =
        db.syncDraftDao().get(key.accountId, key.problemId, key.revisionId, key.runtimeId)?.toModel()

    override fun listDrafts(accountId: String): List<RecoverableDraft> =
        db.syncDraftDao().listForAccount(accountId).map { it.toModel() }

    override fun putPending(op: PendingReceiptOperation) {
        db.syncPendingOperationDao().put(op.toEntity())
    }

    override fun getPending(accountId: String, operationId: String): PendingReceiptOperation? =
        db.syncPendingOperationDao().get(accountId, operationId)?.toModel()

    override fun listPending(accountId: String): List<PendingReceiptOperation> =
        db.syncPendingOperationDao().listForAccount(accountId).map { it.toModel() }

    override fun putReceipt(receipt: DraftSubmissionReceipt) {
        synchronized(this) {
            val byId = db.syncReceiptDao().getByReceiptId(receipt.accountId, receipt.receiptId)
            val byOp = db.syncReceiptDao().getByOperationId(receipt.accountId, receipt.operationId)
            val existing = byId ?: byOp
            if (existing != null) {
                require(existing.codeSnapshot == receipt.codeSnapshot && existing.payloadFingerprint == receipt.payloadFingerprint) {
                    "Room receipt snapshot is immutable: refusing to overwrite ${existing.receiptId}"
                }
                return
            }
            db.syncReceiptDao().insertIgnore(receipt.toEntity())
        }
    }

    override fun listReceipts(accountId: String): List<DraftSubmissionReceipt> =
        db.syncReceiptDao().listForAccount(accountId).map { it.toModel() }

    override fun putConflict(conflict: DraftVersionConflict) {
        val l = conflict.localDraft
        val r = conflict.remoteDraft
        db.syncDraftConflictDao().put(
            SyncDraftConflictEntity(
                accountId = conflict.key.accountId,
                problemId = conflict.key.problemId,
                revisionId = conflict.key.revisionId,
                runtimeId = conflict.key.runtimeId,
                localCode = l.code,
                localVersionSnapshot = l.localVersion,
                localBaseVersion = l.baseVersion,
                remoteCode = r.code,
                remoteVersion = r.version,
                remoteBaseVersion = r.baseVersion,
                detectedAtEpochMs = conflict.detectedAtEpochMs,
            ),
        )
    }

    override fun getConflict(key: DraftSyncKey): DraftVersionConflict? =
        db.syncDraftConflictDao().get(key.accountId, key.problemId, key.revisionId, key.runtimeId)?.toModel()

    override fun listConflicts(accountId: String): List<DraftVersionConflict> =
        db.syncDraftConflictDao().listForAccount(accountId).map { it.toModel() }

    override fun close() {
        // Store does not own the shared Room database lifecycle; caller closes RoomDatabase explicitly.
    }
}

private fun RecoverableDraft.toEntity() = SyncDraftEntity(
    accountId = key.accountId,
    problemId = key.problemId,
    revisionId = key.revisionId,
    runtimeId = key.runtimeId,
    code = code,
    cursorPosition = cursorPosition,
    localVersion = localVersion,
    baseVersion = baseVersion,
    currentVersionSubmissionCount = currentVersionSubmissionCount,
    updatedAtEpochMs = updatedAtEpochMs,
)

private fun SyncDraftEntity.toModel() = RecoverableDraft(
    key = DraftSyncKey(accountId, problemId, revisionId, runtimeId),
    code = code,
    cursorPosition = cursorPosition,
    localVersion = localVersion,
    baseVersion = baseVersion,
    currentVersionSubmissionCount = currentVersionSubmissionCount,
    updatedAtEpochMs = updatedAtEpochMs,
)

private fun PendingReceiptOperation.toEntity() = SyncPendingOperationEntity(
    operationId = operationId,
    idempotencyKey = idempotencyKey,
    accountId = accountId,
    problemId = key.problemId,
    revisionId = key.revisionId,
    runtimeId = key.runtimeId,
    localVersion = localVersion,
    baseVersion = baseVersion,
    codeSnapshot = codeSnapshot,
    payloadFingerprint = payloadFingerprint,
    status = status.wire,
    createdAtEpochMs = createdAtEpochMs,
)

private fun SyncPendingOperationEntity.toModel() = PendingReceiptOperation(
    operationId = operationId,
    idempotencyKey = idempotencyKey,
    accountId = accountId,
    key = DraftSyncKey(accountId, problemId, revisionId, runtimeId),
    localVersion = localVersion,
    baseVersion = baseVersion,
    codeSnapshot = codeSnapshot,
    payloadFingerprint = payloadFingerprint,
    status = PendingOpStatus.entries.first { it.wire == status },
    createdAtEpochMs = createdAtEpochMs,
)

private fun DraftSubmissionReceipt.toEntity() = SyncReceiptEntity(
    receiptId = receiptId,
    operationId = operationId,
    idempotencyKey = idempotencyKey,
    accountId = accountId,
    problemId = key.problemId,
    revisionId = key.revisionId,
    runtimeId = key.runtimeId,
    localVersion = localVersion,
    baseVersion = baseVersion,
    codeSnapshot = codeSnapshot,
    payloadFingerprint = payloadFingerprint,
    serverRecordId = serverRecordId,
    issuedAtServerMs = issuedAtServerMs,
)

private fun SyncReceiptEntity.toModel() = DraftSubmissionReceipt(
    receiptId = receiptId,
    operationId = operationId,
    idempotencyKey = idempotencyKey,
    accountId = accountId,
    key = DraftSyncKey(accountId, problemId, revisionId, runtimeId),
    localVersion = localVersion,
    baseVersion = baseVersion,
    codeSnapshot = codeSnapshot,
    payloadFingerprint = payloadFingerprint,
    serverRecordId = serverRecordId,
    issuedAtServerMs = issuedAtServerMs,
)

private fun SyncDraftConflictEntity.toModel(): DraftVersionConflict {
    val key = DraftSyncKey(accountId, problemId, revisionId, runtimeId)
    return DraftVersionConflict(
        key = key,
        localDraft = RecoverableDraft(
            key = key,
            code = localCode,
            cursorPosition = localCode.length,
            localVersion = localVersionSnapshot,
            baseVersion = localBaseVersion,
            currentVersionSubmissionCount = 0,
            updatedAtEpochMs = detectedAtEpochMs,
        ),
        remoteDraft = RemoteDraftCopy(
            key = key,
            code = remoteCode,
            version = remoteVersion,
            baseVersion = remoteBaseVersion,
        ),
        detectedAtEpochMs = detectedAtEpochMs,
    )
}
