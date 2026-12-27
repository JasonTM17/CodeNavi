package dev.codenavi.app.data.catalog

import androidx.room.withTransaction
import dev.codenavi.app.core.database.CatalogCacheEntity
import dev.codenavi.app.core.database.CodeNaviDatabase
import dev.codenavi.app.core.model.ErrorMapper
import dev.codenavi.app.core.model.ProblemMode
import dev.codenavi.app.core.model.ProblemSummary
import dev.codenavi.app.core.network.ApiClient
import dev.codenavi.app.core.network.ApiException
import dev.codenavi.app.core.session.ActiveSession
import dev.codenavi.app.core.session.SessionManager
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

data class CatalogFilter(
    val mode: ProblemMode? = null,
    val difficulty: String? = null,
    val bookmarkedOnly: Boolean = false,
) {
    val isActive: Boolean get() = mode != null || difficulty != null || bookmarkedOnly
}

sealed interface CatalogState {
    val accountKey: String

    data class Loading(override val accountKey: String) : CatalogState

    data class Content(
        val items: List<ProblemSummary>,
        val isStale: Boolean = false,
        override val accountKey: String,
    ) : CatalogState

    data class StaleContent(
        val items: List<ProblemSummary>,
        val causeCode: String,
        override val accountKey: String,
    ) : CatalogState

    /** Server returned zero problems and no user filter is active. */
    data class EmptyCatalog(override val accountKey: String) : CatalogState

    /** Cached/unfiltered catalog has rows, but the active filter excluded all of them. */
    data class FilterTooNarrow(val isStale: Boolean = false, override val accountKey: String) : CatalogState

    /** Judge / capability endpoint paused (503 CAPABILITIES_EMPTY / JUDGE_PAUSED), distinct from offline. */
    data class JudgePaused(val causeCode: String, val messageKey: String, override val accountKey: String) : CatalogState

    /** 401 session expired, distinct from generic error and offline. */
    data class SessionExpired(val code: String, val messageKey: String, override val accountKey: String) : CatalogState

    data class ErrorState(
        val code: String,
        val canRetry: Boolean,
        val messageKey: String,
        override val accountKey: String,
    ) : CatalogState
}

private sealed interface FetchOutcome {
    data object Idle : FetchOutcome
    data class Fetching(val generation: Long) : FetchOutcome
    data object Success : FetchOutcome
    data class Failed(val code: String, val httpStatus: Int) : FetchOutcome
}

class CatalogRepository(
    private val database: CodeNaviDatabase,
    private val apiClient: ApiClient,
    private val sessionManager: SessionManager,
    private val scope: CoroutineScope,
    private val clock: () -> Long = { System.currentTimeMillis() },
) {
    private val catalogDao = database.catalogDao()
    private val filter = MutableStateFlow(CatalogFilter())
    private val refreshStatus = MutableStateFlow<FetchOutcome>(FetchOutcome.Idle)
    private var activeFetchJob: Job? = null

    private val _staleDropEvents = kotlinx.coroutines.flow.MutableStateFlow(0)
    val staleDropEvents: kotlinx.coroutines.flow.StateFlow<Int> = _staleDropEvents

    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    val state: StateFlow<CatalogState> = sessionManager.session
        .flatMapLatest { session ->
            val accountKey = session?.accountId ?: CatalogCacheEntity.GUEST_CATALOG_ACCOUNT_KEY
            combine(catalogDao.observeCatalog(accountKey), filter, refreshStatus) { cached, f, outcome ->
                reduce(accountKey, cached, f, outcome)
            }
        }
        .stateIn(
            scope = scope,
            started = SharingStarted.Eagerly,
            initialValue = CatalogState.Loading(CatalogCacheEntity.GUEST_CATALOG_ACCOUNT_KEY),
        )

    init {
        scope.launch {
            sessionManager.session.collect { session ->
                activeFetchJob?.cancel()
                refreshStatus.value = FetchOutcome.Idle
                activeFetchJob = scope.launch { runFetch(session) }
            }
        }
    }

    fun setFilter(newFilter: CatalogFilter) {
        filter.value = newFilter
    }

    fun clearFilters() {
        filter.value = CatalogFilter()
    }

    suspend fun refreshNow() {
        runFetch(sessionManager.currentSession)
    }

    private suspend fun runFetch(session: ActiveSession?) {
        val capturedGen = sessionManager.currentGeneration
        val accountKey = session?.accountId ?: CatalogCacheEntity.GUEST_CATALOG_ACCOUNT_KEY
        val domainId = session?.domainId ?: "default"
        refreshStatus.value = FetchOutcome.Fetching(capturedGen)

        try {
            val items = apiClient.getCatalog(
                accountId = accountKey,
                domainId = domainId,
                accessToken = null, // Token attachment belongs to OkHttp interceptor; never persisted in Room.
            )
            if (!isStillCurrent(session, capturedGen)) {
                _staleDropEvents.value += 1
                return
            }

            val rows = items.map { item ->
                CatalogCacheEntity(
                    accountId = accountKey,
                    problemId = item.problemId,
                    title = item.title,
                    mode = item.mode.wire,
                    modeRaw = item.modeRaw,
                    enumDegraded = item.enumDegraded,
                    difficulty = item.difficulty,
                    revisionId = item.revisionId,
                    bestStars = item.bestStars,
                    bookmarked = item.bookmarked,
                    domainId = domainId,
                    cachedAtEpochMs = clock(),
                    isStale = false,
                )
            }
            database.withTransaction {
                catalogDao.deleteByAccount(accountKey)
                catalogDao.upsertAll(rows)
            }
            if (isStillCurrent(session, capturedGen)) {
                refreshStatus.value = FetchOutcome.Success
            }
        } catch (ce: CancellationException) {
            if (!isStillCurrent(session, capturedGen)) {
                _staleDropEvents.value += 1
            }
            throw ce
        } catch (e: ApiException) {
            if (!isStillCurrent(session, capturedGen)) return
            val code = if (e.httpStatus == 401) "AUTHENTICATION_REQUIRED" else e.code
            catalogDao.markAllStaleForAccount(accountKey)
            refreshStatus.value = FetchOutcome.Failed(code, e.httpStatus)
        } catch (_: Exception) {
            if (!isStillCurrent(session, capturedGen)) return
            catalogDao.markAllStaleForAccount(accountKey)
            refreshStatus.value = FetchOutcome.Failed("NETWORK_OFFLINE", 0)
        }
    }

    private fun isStillCurrent(session: ActiveSession?, capturedGen: Long): Boolean {
        if (sessionManager.currentGeneration != capturedGen) return false
        return if (session == null) sessionManager.currentSession == null
        else sessionManager.isCurrent(capturedGen, session.accountId)
    }

    private fun reduce(
        accountKey: String,
        cached: List<CatalogCacheEntity>,
        f: CatalogFilter,
        outcome: FetchOutcome,
    ): CatalogState {
        val filtered = cached.filter { entity ->
            (f.mode == null || entity.mode == f.mode.wire) &&
                (f.difficulty == null || entity.difficulty == f.difficulty) &&
                (!f.bookmarkedOnly || entity.bookmarked)
        }
        val mapped = filtered.map { entity ->
            ProblemSummary(
                problemId = entity.problemId,
                title = entity.title,
                mode = ProblemMode.fromWireOrUnknown(entity.mode),
                modeRaw = entity.modeRaw,
                enumDegraded = entity.enumDegraded,
                difficulty = entity.difficulty,
                difficultyRaw = entity.difficulty,
                revisionId = entity.revisionId,
                bestStars = entity.bestStars,
                bookmarked = entity.bookmarked,
            )
        }

        when (outcome) {
            is FetchOutcome.Failed -> {
                if (outcome.code == "CAPABILITIES_EMPTY" || outcome.code == "JUDGE_PAUSED") {
                    return CatalogState.JudgePaused(
                        causeCode = outcome.code,
                        messageKey = ErrorMapper.messageKeyFor(outcome.code),
                        accountKey = accountKey,
                    )
                }
                if (outcome.code == "AUTHENTICATION_REQUIRED" || outcome.code == "SESSION_EXPIRED") {
                    return CatalogState.SessionExpired(
                        code = outcome.code,
                        messageKey = ErrorMapper.messageKeyFor(outcome.code),
                        accountKey = accountKey,
                    )
                }
                if (mapped.isNotEmpty()) {
                    return CatalogState.StaleContent(mapped, outcome.code, accountKey)
                }
                if (cached.isNotEmpty() && f.isActive) {
                    return CatalogState.FilterTooNarrow(isStale = true, accountKey = accountKey)
                }
                val retryable = outcome.code == "NETWORK_OFFLINE" || outcome.httpStatus == 429 || outcome.httpStatus == 503
                return CatalogState.ErrorState(
                    code = outcome.code,
                    canRetry = retryable,
                    messageKey = ErrorMapper.messageKeyFor(outcome.code),
                    accountKey = accountKey,
                )
            }
            is FetchOutcome.Fetching -> if (cached.isEmpty()) return CatalogState.Loading(accountKey)
            else -> Unit
        }

        return when {
            cached.isEmpty() -> CatalogState.EmptyCatalog(accountKey)
            filtered.isEmpty() -> CatalogState.FilterTooNarrow(isStale = false, accountKey = accountKey)
            else -> CatalogState.Content(
                items = mapped,
                isStale = outcome is FetchOutcome.Fetching || cached.any { it.isStale },
                accountKey = accountKey,
            )
        }
    }

    suspend fun cleanupAccount(accountId: String) {
        catalogDao.deleteByAccount(accountId)
    }
}
