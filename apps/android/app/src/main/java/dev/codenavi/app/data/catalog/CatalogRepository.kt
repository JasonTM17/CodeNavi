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
import java.util.Locale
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
    val query: String = "",
) {
    val isActive: Boolean get() = mode != null || difficulty != null || bookmarkedOnly || query.isNotBlank()
}

sealed interface BookmarkToggleResult {
    data class Updated(val problemId: Int, val bookmarked: Boolean) : BookmarkToggleResult
    data object AuthRequired : BookmarkToggleResult
    data object StaleDropped : BookmarkToggleResult
    data class Failed(val code: String, val messageKey: String) : BookmarkToggleResult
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
    /**
     * Test/QA seam that runs immediately before the Room write transaction, after the cheap
     * pre-check. It lets a regression test interleave a logout deterministically.
     */
    private val beforeRoomWrite: suspend () -> Unit = {},
) {
    private val catalogDao = database.catalogDao()
    private val filter = MutableStateFlow(CatalogFilter())
    private val refreshStatus = MutableStateFlow<FetchOutcome>(FetchOutcome.Idle)
    @Volatile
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
        activeFetchJob?.cancel()
        val session = sessionManager.currentSession
        val job = scope.launch { runFetch(session) }
        activeFetchJob = job
        try {
            job.join()
        } catch (ce: CancellationException) {
            job.cancel()
            throw ce
        }
    }

    suspend fun getCachedProblem(problemId: Int): ProblemSummary? {
        if (problemId <= 0) return null
        val session = sessionManager.currentSession
        val accountKey = session?.accountId ?: CatalogCacheEntity.GUEST_CATALOG_ACCOUNT_KEY
        val domainId = session?.domainId ?: "default"
        val entity = catalogDao.getProblem(accountKey, problemId) ?: return null
        if (entity.domainId != domainId) return null
        return entity.toSummary()
    }

    /**
     * Sends a server bookmark toggle POST and updates the account-scoped Room cache ONLY after
     * confirming the active session generation has not changed. Guest calls fail closed without
     * mutating server state or local cache.
     */
    suspend fun setBookmark(problemId: Int, bookmarked: Boolean): BookmarkToggleResult {
        if (problemId <= 0) {
            return BookmarkToggleResult.Failed("INVALID_PROBLEM_ID", ErrorMapper.messageKeyFor("INVALID_PROBLEM_ID"))
        }
        val session = sessionManager.currentSession ?: return BookmarkToggleResult.AuthRequired
        val capturedGen = sessionManager.currentGeneration
        return try {
            val result = apiClient.setBookmark(problemId = problemId, bookmarked = bookmarked, accessToken = null)
            if (!isStillCurrent(session, capturedGen)) {
                _staleDropEvents.value += 1
                return BookmarkToggleResult.StaleDropped
            }
            if (result.problemId != problemId) {
                return BookmarkToggleResult.Failed("CONTRACT_MISMATCH", ErrorMapper.messageKeyFor("CONTRACT_MISMATCH"))
            }
            catalogDao.updateBookmark(session.accountId, problemId, result.bookmarked)
            BookmarkToggleResult.Updated(problemId = result.problemId, bookmarked = result.bookmarked)
        } catch (ce: CancellationException) {
            if (!isStillCurrent(session, capturedGen)) {
                _staleDropEvents.value += 1
            }
            throw ce
        } catch (e: ApiException) {
            if (!isStillCurrent(session, capturedGen)) {
                _staleDropEvents.value += 1
                return BookmarkToggleResult.StaleDropped
            }
            if (e.httpStatus == 401) {
                BookmarkToggleResult.AuthRequired
            } else {
                BookmarkToggleResult.Failed(e.code, ErrorMapper.messageKeyFor(e.code))
            }
        } catch (_: Exception) {
            if (!isStillCurrent(session, capturedGen)) {
                _staleDropEvents.value += 1
                return BookmarkToggleResult.StaleDropped
            }
            BookmarkToggleResult.Failed("NETWORK_OFFLINE", ErrorMapper.messageKeyFor("NETWORK_OFFLINE"))
        }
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
            beforeRoomWrite()
            database.withTransaction {
                // Re-check inside the write transaction: logout can land after the cheap pre-check,
                // and the stale response must never repopulate Room for the dead session.
                if (!isStillCurrent(session, capturedGen)) {
                    _staleDropEvents.value += 1
                    return@withTransaction
                }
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
        val normalizedQuery = f.query.trim().lowercase(Locale.ROOT)
        val filtered = cached.filter { entity ->
            val matchesQuery = normalizedQuery.isEmpty() ||
                entity.title.lowercase(Locale.ROOT).contains(normalizedQuery) ||
                entity.problemId.toString().contains(normalizedQuery) ||
                entity.difficulty.lowercase(Locale.ROOT).contains(normalizedQuery) ||
                entity.modeRaw.lowercase(Locale.ROOT).contains(normalizedQuery)
            (f.mode == null || entity.mode == f.mode.wire) &&
                (f.difficulty == null || entity.difficulty == f.difficulty) &&
                (!f.bookmarkedOnly || entity.bookmarked) &&
                matchesQuery
        }
        val mapped = filtered.map { entity -> entity.toSummary() }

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

    private fun CatalogCacheEntity.toSummary() = ProblemSummary(
        problemId = problemId,
        title = title,
        mode = ProblemMode.fromWireOrUnknown(mode),
        modeRaw = modeRaw,
        enumDegraded = enumDegraded,
        difficulty = difficulty,
        difficultyRaw = difficulty,
        revisionId = revisionId,
        bestStars = bestStars,
        bookmarked = bookmarked,
    )
}
