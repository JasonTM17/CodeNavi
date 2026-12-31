package dev.codenavi.app.core.session

import dev.codenavi.app.core.network.ApiClient
import dev.codenavi.app.core.network.ApiException
import dev.codenavi.app.core.network.SessionTokenBinding
import dev.codenavi.app.core.network.TokenBundle
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

data class ActiveSession(
    val accountId: String,
    val sessionId: String,
    val domainId: String,
    val generation: Long,
)

class SessionStaleException(message: String = "Session changed while refresh was in flight") :
    CancellationException(message)

class SessionManager(
    private val apiClient: ApiClient,
    private val tokenStore: TokenStore,
    private val workCanceller: WorkCanceller,
    private val cacheCleaner: CacheCleaner,
    private val onAccountDataCleared: suspend (accountId: String) -> Unit = {},
    private val defaultDomainId: String = "default",
    /**
     * Drops the shared transport's in-memory cookies and CSRF token. Called on every logout,
     * including when the server revocation fails (offline/401/5xx), so no surface keeps a stale
     * session secret after the account is gone (ADR 0017).
     */
    private val localSessionStateClearer: () -> Unit = {},
) {
    private val _session = MutableStateFlow<ActiveSession?>(null)
    val session: StateFlow<ActiveSession?> = _session.asStateFlow()

    private val stateLock = Mutex()
    private val refreshMutex = Mutex()

    init {
        // Production OkHttp transports resolve the active Bearer token from this manager's
        // TokenStore when a caller passes a null access token (never persisted outside TokenStore).
        (apiClient as? SessionTokenBinding)?.bindSessionTokenProvider {
            tokenStoreAccessTokenForCheck()
        }
    }

    @Volatile
    private var generationCounter: Long = 0L

    private class ScopeEntry(val scope: CoroutineScope, @Volatile var active: Boolean = true)

    private val scopesByGeneration = ConcurrentHashMap<Long, ScopeEntry>()

    private val _sessionScopesActive = MutableStateFlow<Map<Long, Boolean>>(emptyMap())
    val sessionScopesActive: StateFlow<Map<Long, Boolean>> = _sessionScopesActive.asStateFlow()

    @Volatile private var lastRotatedSessionId: String? = null
    @Volatile private var lastRotatedFromToken: String? = null

    val currentGeneration: Long get() = generationCounter
    val currentSession: ActiveSession? get() = _session.value
    val currentAccountId: String? get() = _session.value?.accountId

    private fun nextGeneration(): Long {
        generationCounter += 1
        return generationCounter
    }

    private fun publishScopeMap() {
        _sessionScopesActive.value = scopesByGeneration.mapValues { it.value.active }
    }

    /** Cancels every previous generation's scope and removes it so cancelled scopes cannot leak. */
    private fun cancelAndPruneScopes() {
        for (generation in scopesByGeneration.keys.toList()) {
            val entry = scopesByGeneration.remove(generation) ?: continue
            entry.active = false
            entry.scope.cancel()
        }
    }

    fun isSessionScopeActive(generation: Long): Boolean =
        scopesByGeneration[generation]?.active == true && scopesByGeneration[generation]?.scope?.isActive == true

    fun isCurrent(generation: Long, accountId: String): Boolean {
        val cur = _session.value
        return cur != null && cur.generation == generation && cur.accountId == accountId
    }

    suspend fun login(accountId: String, domainId: String = defaultDomainId, tokens: TokenBundle) {
        require(accountId.isNotBlank()) { "accountId must not be blank" }
        val previous = _session.value
        val newGen: Long
        stateLock.withLock {
            newGen = nextGeneration()
            cancelAndPruneScopes()
            val newScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
            scopesByGeneration[newGen] = ScopeEntry(newScope, active = true)
            publishScopeMap()
            _session.value = ActiveSession(
                accountId = accountId,
                sessionId = "sess-$accountId-$newGen",
                domainId = domainId,
                generation = newGen,
            )
        }

        if (previous != null && previous.accountId != accountId) {
            cleanupAccount(previous.accountId)
        } else if (previous == null) {
            cleanupEphemeralGuest()
        }
        // Only persist tokens if this login generation is still active (prevents concurrent logout resurrection).
        stateLock.withLock {
            if (_session.value?.generation == newGen) {
                tokenStore.saveTokens(accountId, tokens)
            }
        }
    }

    suspend fun logout() {
        val previous = _session.value
        // Revoke with the token that is STILL valid: the generation bump below invalidates the
        // transport's session-token provider, so capture it first.
        val previousToken = previous?.let { tokenStore.getTokens(it.accountId)?.accessToken }
        runCatching { apiClient.logout(previousToken) }
        runCatching { localSessionStateClearer() }
        stateLock.withLock {
            nextGeneration() // invalidate all in-flight requests and refreshes immediately
            cancelAndPruneScopes()
            publishScopeMap()
            _session.value = null
        }
        if (previous != null) {
            cleanupAccount(previous.accountId)
        }
        tokenStore.clearAll()
        cleanupEphemeralGuest()
    }

    private suspend fun cleanupAccount(oldAccountId: String) {
        // Tag is opaque accountId, never user PII (email/name).
        workCanceller.cancelAllWorkByTag(oldAccountId)
        cacheCleaner.clearForAccount(oldAccountId)
        tokenStore.clearTokens(oldAccountId)
        onAccountDataCleared(oldAccountId)
    }

    private suspend fun cleanupEphemeralGuest() {
        workCanceller.cancelAllWorkByTag(EPHEMERAL_GUEST_WORK_TAG)
    }

    /**
     * SingleFlight refresh with Mutex + double-checked generation/account/sessionId.
     * Concurrent callers passing their failed access token share ONE network refresh:
     * the second caller sees the token already rotated for the same session generation and skips HTTP.
     */
    suspend fun tokenStoreAccessTokenForCheck(): String? {
        val account = _session.value?.accountId ?: return null
        return tokenStore.getTokens(account)?.accessToken
    }

    suspend fun refreshSession(failedAccessToken: String? = null): String {
        val initial = _session.value ?: throw SessionStaleException("No active session for refresh")
        val capturedGen = initial.generation
        val capturedAccountId = initial.accountId
        val capturedSessionId = initial.sessionId

        refreshMutex.withLock {
            // Double-check under mutex: session still current before spending a refresh call.
            val before = _session.value ?: throw SessionStaleException("Session cleared before refresh")
            if (before.generation != capturedGen || before.accountId != capturedAccountId ||
                before.sessionId != capturedSessionId
            ) {
                throw SessionStaleException()
            }
            val currentTokens = tokenStore.getTokens(capturedAccountId)
            if (failedAccessToken != null &&
                lastRotatedSessionId == capturedSessionId &&
                lastRotatedFromToken == failedAccessToken &&
                currentTokens != null
            ) {
                // Another caller already rotated tokens from failedAccessToken for this session.
                return currentTokens.accessToken
            }

            val usedRefreshToken = currentTokens?.refreshToken
                ?: throw SessionStaleException("Missing refresh token")
            val refreshed = try {
                apiClient.refreshTokens(usedRefreshToken)
            } catch (e: ApiException) {
                // Spring exposes no native refresh grant: a 401 forces re-authentication instead
                // of an invented OAuth token exchange.
                if (e.httpStatus == 401 || e.code == "REAUTH_REQUIRED") {
                    throw SessionStaleException("Bearer session requires re-authentication")
                }
                throw e
            }

            // Double-check AFTER network I/O before persisting tokens: never overwrite a newer session.
            stateLock.withLock {
                val after = _session.value ?: throw SessionStaleException()
                if (after.generation != capturedGen || after.accountId != capturedAccountId ||
                    after.sessionId != capturedSessionId
                ) {
                    throw SessionStaleException()
                }
                tokenStore.saveTokens(capturedAccountId, refreshed)
                lastRotatedSessionId = capturedSessionId
                lastRotatedFromToken = currentTokens.accessToken
            }
            return refreshed.accessToken
        }
    }

    companion object {
        const val EPHEMERAL_GUEST_WORK_TAG = "ephemeral-guest-draft-sync"
    }
}
