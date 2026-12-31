package dev.codenavi.app.feature.catalog

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dev.codenavi.app.core.model.ErrorMapper
import dev.codenavi.app.core.navigation.AppLinkConfig
import dev.codenavi.app.core.network.ApiClient
import dev.codenavi.app.core.network.ApiException
import dev.codenavi.app.core.session.SessionManager
import dev.codenavi.app.core.session.SessionStaleException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.launch

enum class SafeFallbackDestination {
    Catalog,
    Home,
}

/**
 * Deliberately holds NO problem title, statement or body - fallback states cannot leak fetched content.
 */
sealed interface DeepLinkUiState {
    data object Idle : DeepLinkUiState
    data object Resolving : DeepLinkUiState
    data class Navigating(val problemId: Int) : DeepLinkUiState
    data class Fallback(
        val destination: SafeFallbackDestination,
        val code: String,
        val messageKey: String,
    ) : DeepLinkUiState
    data class AuthRequired(val pendingProblemId: Int, val messageKey: String) : DeepLinkUiState
}

sealed interface DeepLinkUiEffect {
    data class NavigateToProblem(val problemId: Int) : DeepLinkUiEffect
    data class NavigateToFallback(val destination: SafeFallbackDestination) : DeepLinkUiEffect
}

/**
 * Resolves typed deep links only after session check, generation check and server authorization.
 * On auth-required links, stores only (problemId, domainId) in memory and re-validates after login.
 *
 * Latest-link-wins concurrency model:
 * - Every link request gets a monotonically increasing [generationCounter] and cancels the prior Job.
 * - We intentionally do NOT serialize network I/O behind a shared Mutex: an old link A stuck on an
 *   uncooperative/NonCancellable call must never block newer link B from resolving and navigating.
 * - After EVERY suspend boundary (and inside every catch block that writes UI state/effects) we check
 *   BOTH coroutine cancellation (`ensureActive`) and deep-link generation (`gen == generationCounter`).
 *   Therefore even if A swallows `CancellationException` and later returns a result, A cannot write
 *   state, mutate `pendingProblemTarget` or emit navigation/fallback effects after B arrives.
 */
class DeepLinkViewModel(
    private val apiClient: ApiClient,
    private val sessionManager: SessionManager,
    private val activeDomainId: () -> String = { sessionManager.currentSession?.domainId ?: "default" },
    private val allowedAppLinkHosts: Set<String> = AppLinkConfig.allowedHosts,
) : ViewModel() {

    private val _uiState = MutableStateFlow<DeepLinkUiState>(DeepLinkUiState.Idle)
    val uiState: StateFlow<DeepLinkUiState> = _uiState.asStateFlow()

    private val _effects = Channel<DeepLinkUiEffect>(Channel.BUFFERED)
    val effects = _effects.receiveAsFlow()

    private val linkLock = Any()

    @Volatile
    private var generationCounter: Long = 0L

    @Volatile
    private var activeResolveJob: Job? = null

    private var pendingProblemTarget: PendingAuthTarget? = null

    private data class PendingAuthTarget(val problemId: Int, val domainId: String)

    /** Internal non-cancellation signal: this resolution was superseded by a newer link generation. */
    private class DeepLinkSupersededException : Exception()

    /** Test-visible handle on the latest tracked openDeepLink Job so tests can join() deterministically. */
    internal fun resolveJobForTest(): Job? = activeResolveJob

    private fun beginNewLinkGeneration(cancelTrackedJob: Boolean): Long = synchronized(linkLock) {
        generationCounter += 1
        if (cancelTrackedJob) {
            activeResolveJob?.cancel()
            activeResolveJob = null
        }
        generationCounter
    }

    private fun isCurrentLinkGeneration(gen: Long): Boolean = gen == generationCounter

    fun openDeepLink(rawLink: String) {
        val (gen, job) = synchronized(linkLock) {
            generationCounter += 1
            val myGen = generationCounter
            activeResolveJob?.cancel()
            val launched = viewModelScope.launch(start = CoroutineStart.LAZY) {
                resolveLinkInternal(rawLink, myGen)
            }
            activeResolveJob = launched
            myGen to launched
        }
        job.start()
    }

    suspend fun resolveLinkNow(rawLink: String): DeepLinkUiState {
        val gen = beginNewLinkGeneration(cancelTrackedJob = true)
        return resolveLinkInternal(rawLink, gen)
    }

    private suspend fun resolveLinkInternal(rawLink: String, gen: Long): DeepLinkUiState {
        val target = DeepLinkParser.parse(
            rawLink,
            activeDomain = activeDomainId(),
            allowedAppLinkHosts = allowedAppLinkHosts,
        )
        if (target !is DeepLinkTarget.Problem) {
            if (isCurrentLinkGeneration(gen)) emitFallback(SafeFallbackDestination.Catalog, "DEEP_LINK_INVALID")
            return _uiState.value
        }
        return resolveProblemWithAuthPolicy(target.problemId, gen)
    }

    private suspend fun checkLinkActive(gen: Long) {
        kotlin.coroutines.coroutineContext.ensureActive()
        if (!isCurrentLinkGeneration(gen)) throw DeepLinkSupersededException()
    }

    private suspend fun resolveProblemWithAuthPolicy(problemId: Int, gen: Long): DeepLinkUiState {
        val sessionAtStart = sessionManager.currentSession
            ?: run {
                if (isCurrentLinkGeneration(gen)) {
                    pendingProblemTarget = PendingAuthTarget(problemId, activeDomainId())
                    _uiState.value = DeepLinkUiState.AuthRequired(
                        pendingProblemId = problemId,
                        messageKey = ErrorMapper.messageKeyFor("AUTHENTICATION_REQUIRED"),
                    )
                    _effects.send(DeepLinkUiEffect.NavigateToFallback(SafeFallbackDestination.Home))
                }
                return _uiState.value
            }

        val startGeneration = sessionManager.currentGeneration
        val domain = sessionAtStart.domainId
        checkLinkActive(gen)
        _uiState.value = DeepLinkUiState.Resolving

        return try {
            // Re-check generation before doing network I/O.
            if (!sessionManager.isCurrent(startGeneration, sessionAtStart.accountId)) {
                throw SessionStaleException()
            }
            checkLinkActive(gen)
            val token = sessionManager.tokenStoreAccessTokenForCheck()
            checkLinkActive(gen)
            if (token == null) {
                if (isCurrentLinkGeneration(gen)) pendingProblemTarget = PendingAuthTarget(problemId, domain)
                throw AuthTokenMissingException()
            }

            // Step 1: session check against server (never trust cached permission alone).
            var checkedSession = try {
                apiClient.getSession(token)
            } catch (e: ApiException) {
                if (e.httpStatus == 401) {
                    val newToken = sessionManager.refreshSession(failedAccessToken = token)
                    checkLinkActive(gen)
                    apiClient.getSession(newToken)
                } else throw e
            }
            checkLinkActive(gen)

            if (checkedSession.accountId != sessionAtStart.accountId ||
                !sessionManager.isCurrent(startGeneration, sessionAtStart.accountId)
            ) {
                throw SessionStaleException()
            }

            val currentToken = sessionManager.tokenStoreAccessTokenForCheck()
            checkLinkActive(gen)
            val accessToken = currentToken ?: token

            // Step 2: server-authorized problem fetch (404/403 on removed, unpublished or wrong-domain).
            val detail = apiClient.getProblem(problemId, domainId = domain, accessToken = accessToken)
            checkLinkActive(gen)

            // Step 3: final guards right before navigation; never upsert cross-account content here.
            if (!sessionManager.isCurrent(startGeneration, sessionAtStart.accountId)) {
                throw SessionStaleException()
            }
            if (detail.domainId != domain || !detail.published) {
                if (isCurrentLinkGeneration(gen)) emitFallback(SafeFallbackDestination.Catalog, "DEEP_LINK_UNAVAILABLE")
                return _uiState.value
            }

            if (isCurrentLinkGeneration(gen)) {
                pendingProblemTarget = null
                val navState = DeepLinkUiState.Navigating(detail.summary.problemId)
                _uiState.value = navState
                _effects.send(DeepLinkUiEffect.NavigateToProblem(detail.summary.problemId))
            }
            _uiState.value
        } catch (_: DeepLinkSupersededException) {
            // A newer link owns the state machine now: zero state writes, zero effects from stale A.
            _uiState.value
        } catch (ce: SessionStaleException) {
            if (isCurrentLinkGeneration(gen)) {
                emitFallback(SafeFallbackDestination.Catalog, "SESSION_CHANGED")
            }
            _uiState.value
        } catch (ce: CancellationException) {
            throw ce
        } catch (_: AuthTokenMissingException) {
            if (isCurrentLinkGeneration(gen)) {
                _uiState.value = DeepLinkUiState.AuthRequired(
                    pendingProblemId = problemId,
                    messageKey = ErrorMapper.messageKeyFor("AUTHENTICATION_REQUIRED"),
                )
                _effects.send(DeepLinkUiEffect.NavigateToFallback(SafeFallbackDestination.Home))
            }
            _uiState.value
        } catch (e: ApiException) {
            if (isCurrentLinkGeneration(gen)) {
                val code = when {
                    e.httpStatus == 401 -> "AUTHENTICATION_REQUIRED"
                    e.httpStatus == 403 -> "PERMISSION_DENIED"
                    e.httpStatus == 404 -> "ROUTE_NOT_FOUND"
                    else -> "DEEP_LINK_UNAVAILABLE"
                }
                if (e.httpStatus == 401 && sessionManager.isCurrent(startGeneration, sessionAtStart.accountId)) {
                    pendingProblemTarget = PendingAuthTarget(problemId, domain)
                }
                emitFallback(SafeFallbackDestination.Catalog, code)
            }
            _uiState.value
        } catch (t: Throwable) {
            // Never convert real coroutine cancellation into a fallback UI state.
            if (t is CancellationException) throw t
            if (isCurrentLinkGeneration(gen)) {
                emitFallback(SafeFallbackDestination.Catalog, "DEEP_LINK_UNAVAILABLE")
            }
            _uiState.value
        }
    }

    /** Called after login completes: re-fetches permission from server, never trusts pre-login cache. */
    fun onAuthenticatedAfterDeepLink() {
        val pending = pendingProblemTarget ?: return
        viewModelScope.launch {
            revalidatePendingAfterLoginNow()
        }
    }

    suspend fun revalidatePendingAfterLoginNow(): DeepLinkUiState? {
        val pending = pendingProblemTarget ?: return null
        val domainMatches = sessionManager.currentSession?.domainId == pending.domainId
        if (!domainMatches) {
            val gen = beginNewLinkGeneration(cancelTrackedJob = true)
            if (isCurrentLinkGeneration(gen)) {
                pendingProblemTarget = null
                emitFallback(SafeFallbackDestination.Catalog, "DEEP_LINK_UNAVAILABLE")
            }
            return _uiState.value
        }
        val gen = beginNewLinkGeneration(cancelTrackedJob = true)
        return resolveProblemWithAuthPolicy(pending.problemId, gen)
    }

    private suspend fun emitFallback(destination: SafeFallbackDestination, code: String) {
        val safeCode = when (code) {
            "DEEP_LINK_INVALID", "ROUTE_NOT_FOUND", "PERMISSION_DENIED", "AUTHENTICATION_REQUIRED", "SESSION_CHANGED" -> code
            else -> "DEEP_LINK_UNAVAILABLE"
        }
        _uiState.value = DeepLinkUiState.Fallback(
            destination = destination,
            code = safeCode,
            messageKey = ErrorMapper.messageKeyFor(safeCode),
        )
        _effects.send(DeepLinkUiEffect.NavigateToFallback(destination))
    }

    private class AuthTokenMissingException : Exception()
}
