package dev.codenavi.app.feature.catalog

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dev.codenavi.app.core.model.ErrorMapper
import dev.codenavi.app.core.network.ApiClient
import dev.codenavi.app.core.network.ApiException
import dev.codenavi.app.core.session.SessionManager
import dev.codenavi.app.core.session.SessionStaleException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

enum class SafeFallbackDestination {
    Catalog,
    Home,
}

/**
 * Deliberately holds NO problem title, statement or body — fallback states cannot leak fetched content.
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
 */
class DeepLinkViewModel(
    private val apiClient: ApiClient,
    private val sessionManager: SessionManager,
    private val activeDomainId: () -> String = { sessionManager.currentSession?.domainId ?: "default" },
) : ViewModel() {

    private val _uiState = MutableStateFlow<DeepLinkUiState>(DeepLinkUiState.Idle)
    val uiState: StateFlow<DeepLinkUiState> = _uiState.asStateFlow()

    private val _effects = Channel<DeepLinkUiEffect>(Channel.BUFFERED)
    val effects = _effects.receiveAsFlow()

    private val resolveMutex = Mutex()
    private var pendingProblemTarget: PendingAuthTarget? = null

    private data class PendingAuthTarget(val problemId: Int, val domainId: String)

    fun openDeepLink(rawLink: String) {
        viewModelScope.launch { resolveLinkNow(rawLink) }
    }

    suspend fun resolveLinkNow(rawLink: String): DeepLinkUiState {
        val target = DeepLinkParser.parse(rawLink, activeDomain = activeDomainId())
        if (target !is DeepLinkTarget.Problem) {
            emitFallback(SafeFallbackDestination.Catalog, "DEEP_LINK_INVALID")
            return _uiState.value
        }
        return resolveProblemWithAuthPolicy(target.problemId, rawLink)
    }

    private suspend fun resolveProblemWithAuthPolicy(problemId: Int, rawLink: String): DeepLinkUiState {
        val sessionAtStart = sessionManager.currentSession
            ?: run {
                pendingProblemTarget = PendingAuthTarget(problemId, activeDomainId())
                _uiState.value = DeepLinkUiState.AuthRequired(
                    pendingProblemId = problemId,
                    messageKey = ErrorMapper.messageKeyFor("AUTHENTICATION_REQUIRED"),
                )
                _effects.send(DeepLinkUiEffect.NavigateToFallback(SafeFallbackDestination.Home))
                return _uiState.value
            }

        val startGeneration = sessionManager.currentGeneration
        val domain = sessionAtStart.domainId
        _uiState.value = DeepLinkUiState.Resolving

        return try {
            resolveMutex.withLock {
                // Re-check generation inside mutex before doing network I/O.
                if (!sessionManager.isCurrent(startGeneration, sessionAtStart.accountId)) {
                    throw SessionStaleException()
                }
                val token = sessionManager.tokenStoreAccessTokenForCheck()
                    ?: run {
                        pendingProblemTarget = PendingAuthTarget(problemId, domain)
                        throw AuthTokenMissingException()
                    }

                // Step 1: session check against server (never trust cached permission alone).
                val checkedSession = try {
                    apiClient.getSession(token)
                } catch (e: ApiException) {
                    if (e.httpStatus == 401) {
                        val newToken = sessionManager.refreshSession(failedAccessToken = token)
                        apiClient.getSession(newToken)
                    } else throw e
                }

                if (checkedSession.accountId != sessionAtStart.accountId ||
                    !sessionManager.isCurrent(startGeneration, sessionAtStart.accountId)
                ) {
                    throw SessionStaleException()
                }

                val currentToken = sessionManager.tokenStoreAccessTokenForCheck() ?: token

                // Step 2: server-authorized problem fetch (404/403 on removed, unpublished or wrong-domain).
                val detail = apiClient.getProblem(problemId, domainId = domain, accessToken = currentToken)

                // Step 3: final generation guard right before navigation; never upsert cross-account content here.
                if (!sessionManager.isCurrent(startGeneration, sessionAtStart.accountId)) {
                    throw SessionStaleException()
                }
                if (detail.domainId != domain || !detail.published) {
                    emitFallback(SafeFallbackDestination.Catalog, "DEEP_LINK_UNAVAILABLE")
                    return@withLock _uiState.value
                }

                pendingProblemTarget = null
                val navState = DeepLinkUiState.Navigating(detail.summary.problemId)
                _uiState.value = navState
                _effects.send(DeepLinkUiEffect.NavigateToProblem(detail.summary.problemId))
                navState
            }
        } catch (ce: SessionStaleException) {
            // Session switched during session check / refresh / problem fetch: cancel old destination, no leak.
            emitFallback(SafeFallbackDestination.Catalog, "SESSION_CHANGED")
            _uiState.value
        } catch (ce: CancellationException) {
            throw ce
        } catch (_: AuthTokenMissingException) {
            _uiState.value = DeepLinkUiState.AuthRequired(
                pendingProblemId = problemId,
                messageKey = ErrorMapper.messageKeyFor("AUTHENTICATION_REQUIRED"),
            )
            _effects.send(DeepLinkUiEffect.NavigateToFallback(SafeFallbackDestination.Home))
            _uiState.value
        } catch (e: ApiException) {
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
            _uiState.value
        } catch (_: Exception) {
            emitFallback(SafeFallbackDestination.Catalog, "DEEP_LINK_UNAVAILABLE")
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
            pendingProblemTarget = null
            emitFallback(SafeFallbackDestination.Catalog, "DEEP_LINK_UNAVAILABLE")
            return _uiState.value
        }
        return resolveProblemWithAuthPolicy(pending.problemId, "codenavi://problem/${pending.problemId}")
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
