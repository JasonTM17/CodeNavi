package dev.codenavi.app.core.session

import dev.codenavi.app.core.network.TokenBundle
import java.io.File
import java.io.FileOutputStream
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.Properties

/**
 * Session expiry guard + persisted expiry metadata store for TC-14 reopen checks.
 *
 * Only non-secret expiry metadata (accountId, expiresAtEpochMs, state, active account pointer) is written
 * to the metadata Properties file. Access/refresh tokens stay exclusively in a TokenStore (in production
 * KeystoreTokenStore; on JVM tests an in-memory or caller-supplied vault — AndroidKeyStore NOT_RUN on JVM).
 *
 * Rules:
 * - expiresAt <= now is expired: NEVER reused for an authenticated request and NEVER auto-refreshed;
 *   marked EXPIRED_REQUIRES_REAUTH durably and requires explicit re-authentication.
 * - A non-expired session belonging to another account is NEVER leaked to the expired account.
 */
data class SessionExpiryMetadata(
    val accountId: String,
    val expiresAtEpochMs: Long,
    val state: String,
) {
    companion object {
        const val STATE_ACTIVE: String = "ACTIVE"
        const val STATE_EXPIRED_REQUIRES_REAUTH: String = "EXPIRED_REQUIRES_REAUTH"
        const val STATE_LOGGED_OUT: String = "LOGGED_OUT"
    }
}

class SessionExpiryMetadataStore(private val file: File) {
    private val lock = Any()
    private var closed = false
    private val records = linkedMapOf<String, SessionExpiryMetadata>()
    private var activeAccountId: String? = null

    init {
        file.parentFile?.mkdirs()
        loadFromDisk()
    }

    private fun loadFromDisk() = synchronized(lock) {
        if (file.isFile && file.length() > 0L) {
            val props = Properties()
            file.inputStream().use { props.load(it) }
            activeAccountId = props.getProperty("activeAccountId")?.takeIf { it.isNotBlank() }
            for (key in props.stringPropertyNames()) {
                if (key.startsWith("expiresAt.") && key.endsWith(".ms")) {
                    val accountId = key.removePrefix("expiresAt.").removeSuffix(".ms")
                    val exp = props.getProperty(key).toLongOrNull() ?: continue
                    val state = props.getProperty("state.$accountId") ?: SessionExpiryMetadata.STATE_ACTIVE
                    records[accountId] = SessionExpiryMetadata(accountId, exp, state)
                }
            }
        }
    }

    private fun ensureOpen() = check(!closed) { "SessionExpiryMetadataStore is closed" }

    private fun persist() = synchronized(lock) {
        ensureOpen()
        val props = Properties()
        activeAccountId?.let { props.setProperty("activeAccountId", it) }
        for (r in records.values) {
            props.setProperty("expiresAt.${r.accountId}.ms", r.expiresAtEpochMs.toString())
            props.setProperty("state.${r.accountId}", r.state)
        }
        val tmp = File(file.parentFile, "${file.name}.tmp")
        FileOutputStream(tmp).use { out ->
            props.store(out, null)
            out.fd.sync()
        }
        try {
            Files.move(tmp.toPath(), file.toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
        } catch (_: AtomicMoveNotSupportedException) {
            Files.move(tmp.toPath(), file.toPath(), StandardCopyOption.REPLACE_EXISTING)
        }
    }

    fun saveMetadata(meta: SessionExpiryMetadata) = synchronized(lock) {
        ensureOpen()
        records[meta.accountId] = meta
        persist()
    }

    fun getMetadata(accountId: String): SessionExpiryMetadata? = synchronized(lock) {
        ensureOpen()
        records[accountId]?.copy()
    }

    fun setActiveAccount(accountId: String?) = synchronized(lock) {
        ensureOpen()
        activeAccountId = accountId
        persist()
    }

    fun getActiveAccountId(): String? = synchronized(lock) {
        ensureOpen()
        activeAccountId
    }

    fun markLoggedOut(accountId: String) = synchronized(lock) {
        ensureOpen()
        val cur = records[accountId]
        if (cur != null) {
            records[accountId] = cur.copy(state = SessionExpiryMetadata.STATE_LOGGED_OUT)
        }
        if (activeAccountId == accountId) activeAccountId = null
        persist()
    }

    fun close() {
        closed = true
    }
}

sealed interface SessionAuthDecision {
    data class Authorized(val accountId: String, val accessToken: String) : SessionAuthDecision
    data class ReAuthRequired(val accountId: String, val reasonCode: String) : SessionAuthDecision
    data class DeniedActiveAccountMismatch(val requestedAccountId: String, val activeAccountId: String?) : SessionAuthDecision
    data object NoActiveSession : SessionAuthDecision
}

class SessionExpiryGuard(
    private val metadataStore: SessionExpiryMetadataStore,
    private val tokenLookup: suspend (accountId: String) -> TokenBundle?,
) {
    var autoRefreshAttemptsBlocked: Int = 0
        private set
    var authenticatedRequestExecutions: Int = 0
        private set

    fun isExpired(meta: SessionExpiryMetadata, nowMs: Long): Boolean =
        meta.expiresAtEpochMs <= nowMs || meta.state == SessionExpiryMetadata.STATE_EXPIRED_REQUIRES_REAUTH

    /**
     * Authorize for a specific account ONLY when it matches the persisted active account pointer:
     * a valid session of account B can never be borrowed by a guard operating under expired account A.
     */
    suspend fun authorizeForAccount(accountId: String, nowMs: Long): SessionAuthDecision {
        val active = metadataStore.getActiveAccountId()
        if (active != accountId) {
            return SessionAuthDecision.DeniedActiveAccountMismatch(
                requestedAccountId = accountId,
                activeAccountId = active,
            )
        }
        val meta = metadataStore.getMetadata(accountId)
            ?: return SessionAuthDecision.ReAuthRequired(accountId, "SESSION_METADATA_MISSING")
        if (meta.state == SessionExpiryMetadata.STATE_LOGGED_OUT) {
            return SessionAuthDecision.ReAuthRequired(accountId, "LOGGED_OUT")
        }
        if (isExpired(meta, nowMs)) {
            if (meta.state != SessionExpiryMetadata.STATE_EXPIRED_REQUIRES_REAUTH) {
                metadataStore.saveMetadata(meta.copy(state = SessionExpiryMetadata.STATE_EXPIRED_REQUIRES_REAUTH))
            }
            return SessionAuthDecision.ReAuthRequired(accountId, "SESSION_EXPIRED")
        }
        val tokens = tokenLookup(accountId)
        if (tokens == null || tokens.accessToken.isBlank()) {
            return SessionAuthDecision.ReAuthRequired(accountId, "TOKEN_ABSENT")
        }
        return SessionAuthDecision.Authorized(accountId, tokens.accessToken)
    }

    suspend fun authorizeActive(nowMs: Long): SessionAuthDecision {
        val active = metadataStore.getActiveAccountId() ?: return SessionAuthDecision.NoActiveSession
        return authorizeForAccount(active, nowMs)
    }

    /**
     * Cold-start restore entry point. Callers must invoke this asynchronously on an IO coroutine
     * (for example `applicationScope.launch`), never via `runBlocking` on the main thread.
     */
    suspend fun restoreOnColdStart(nowMs: Long): SessionAuthDecision = authorizeActive(nowMs)

    /**
     * Automatic refresh on app reopen / background resume: strictly refuses when expiresAt <= now.
     * Returns true only when a refresh actually executed for a non-expired session.
     */
    suspend fun refreshAutomatically(
        nowMs: Long,
        refreshedExpiresAtMs: Long = nowMs + 60_000L,
        refreshCall: suspend (String) -> TokenBundle,
    ): Boolean {
        val active = metadataStore.getActiveAccountId() ?: return false
        val meta = metadataStore.getMetadata(active) ?: return false
        if (meta.state == SessionExpiryMetadata.STATE_LOGGED_OUT || isExpired(meta, nowMs)) {
            autoRefreshAttemptsBlocked += 1
            if (meta.state != SessionExpiryMetadata.STATE_EXPIRED_REQUIRES_REAUTH &&
                meta.state != SessionExpiryMetadata.STATE_LOGGED_OUT
            ) {
                metadataStore.saveMetadata(meta.copy(state = SessionExpiryMetadata.STATE_EXPIRED_REQUIRES_REAUTH))
            }
            return false
        }
        val tokens = tokenLookup(active) ?: return false
        val refreshed = refreshCall(tokens.refreshToken)
        metadataStore.saveMetadata(meta.copy(expiresAtEpochMs = refreshedExpiresAtMs, state = SessionExpiryMetadata.STATE_ACTIVE))
        check(refreshed.accessToken.isNotBlank())
        return true
    }

    /**
     * Runs the network block ONLY with a non-expired token belonging to the active account.
     * Returns true iff the authenticated request was dispatched.
     */
    suspend fun performAuthenticatedRequest(
        nowMs: Long,
        block: suspend (accountId: String, accessToken: String) -> Unit,
    ): Boolean {
        val decision = authorizeActive(nowMs)
        if (decision !is SessionAuthDecision.Authorized) return false
        authenticatedRequestExecutions += 1
        block(decision.accountId, decision.accessToken)
        return true
    }
}
