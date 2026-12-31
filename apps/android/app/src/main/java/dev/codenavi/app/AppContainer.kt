package dev.codenavi.app

import android.app.Application
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.room.Room
import androidx.work.WorkManager
import dev.codenavi.app.core.database.ALL_MIGRATIONS
import dev.codenavi.app.core.database.CodeNaviDatabase
import dev.codenavi.app.core.network.ApiClient
import dev.codenavi.app.core.network.CanonicalHttpTransport
import dev.codenavi.app.core.network.InMemoryCookieJar
import dev.codenavi.app.core.network.OkHttpApiClient
import dev.codenavi.app.core.network.OkHttpLearningAndTutorClient
import dev.codenavi.app.core.network.OkHttpSubmissionClient
import dev.codenavi.app.core.network.SubmissionClient
import dev.codenavi.app.core.preferences.UserPreferencesRepository
import dev.codenavi.app.core.preferences.userPreferencesDataStore
import dev.codenavi.app.core.session.CacheCleaner
import dev.codenavi.app.core.session.KeystoreTokenStore
import dev.codenavi.app.core.session.SessionExpiryGuard
import dev.codenavi.app.core.session.SessionExpiryMetadataStore
import dev.codenavi.app.core.session.SessionManager
import dev.codenavi.app.core.session.TokenStore
import dev.codenavi.app.core.session.WorkManagerCanceller
import dev.codenavi.app.data.catalog.CatalogRepository
import dev.codenavi.app.feature.auth.AuthViewModel
import dev.codenavi.app.feature.catalog.CatalogViewModel
import dev.codenavi.app.feature.catalog.DeepLinkViewModel
import dev.codenavi.app.feature.history.SubmissionHistoryViewModel
import dev.codenavi.app.feature.home.HomeViewModel
import dev.codenavi.app.feature.problem.ProblemDetailViewModel
import dev.codenavi.app.feature.settings.SettingsViewModel
import dev.codenavi.app.feature.workspace.WorkspaceDraftStore
import dev.codenavi.app.feature.workspace.WorkspaceViewModel
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/**
 * Manual dependency injection container (Hilt deferred: NOT_IMPLEMENTED for foundation wave to keep
 * KSP/Built-in Kotlin surface minimal and avoid DI graph coupling in tests).
 *
 * One [CanonicalHttpTransport] backs every canonical `codenavi/api/v1` client so the Bearer token,
 * the in-memory cookie jar, the double-submit `X-CodeNavi-CSRF` header and the same-origin `Origin`
 * header are identical on catalog/problem/session/auth ([apiClient]) and learning-draft,
 * learning-preferences, tutor-consent and tutor-ask ([learningAndTutorClient]) calls. Logout clears
 * that single transport, so no surface keeps a stale cookie or CSRF token (ADR 0017).
 */
class AppContainer(application: Application) {
    val applicationScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    val database: CodeNaviDatabase = Room.databaseBuilder(
        application,
        CodeNaviDatabase::class.java,
        "codenavi-local.db",
    )
        .addMigrations(*ALL_MIGRATIONS)
        // Destructive schema fallback is intentionally never enabled: drafts must survive upgrades.
        .build()

    val userPreferencesRepository: UserPreferencesRepository =
        UserPreferencesRepository(application.userPreferencesDataStore)

    val tokenStore: TokenStore = KeystoreTokenStore(application)

    /** Non-secret expiry metadata; tokens remain exclusively in [tokenStore]. */
    private val sessionExpiryMetadataStore: SessionExpiryMetadataStore by lazy {
        SessionExpiryMetadataStore(File(application.filesDir, "codenavi-session-expiry.properties"))
    }

    val sessionExpiryGuard: SessionExpiryGuard by lazy {
        SessionExpiryGuard(sessionExpiryMetadataStore) { accountId -> tokenStore.getTokens(accountId) }
    }

    /** Single HTTP transport for the whole canonical API surface (cookie jar, CSRF, Bearer). */
    val httpTransport: CanonicalHttpTransport = CanonicalHttpTransport(
        baseUrl = BuildConfig.API_BASE_URL,
        cookieJar = InMemoryCookieJar(),
    )

    val apiClient: ApiClient = OkHttpApiClient(httpTransport)

    /** Learning drafts/preferences and tutor consent/ask routes, sharing [httpTransport]. */
    val learningAndTutorClient: OkHttpLearningAndTutorClient = OkHttpLearningAndTutorClient(httpTransport)

    /** Real judge submissions and history, sharing [httpTransport] with the auth/session surface. */
    val submissionClient: SubmissionClient = OkHttpSubmissionClient(httpTransport)

    val sessionManager: SessionManager = SessionManager(
        apiClient = apiClient,
        tokenStore = tokenStore,
        workCanceller = WorkManagerCanceller(WorkManager.getInstance(application)),
        cacheCleaner = CacheCleaner { _ -> /* OkHttp cache disabled for session JSON (no-store policy) */ },
        onAccountDataCleared = { oldAccountId ->
            database.catalogDao().deleteByAccount(oldAccountId)
            database.draftDao().deleteByAccount(oldAccountId)
            draftStore.clearForAccount(oldAccountId)
            draftStore.clearGuestDrafts()
        },
        localSessionStateClearer = { httpTransport.clearLocalSessionState() },
    )

    val catalogRepository: CatalogRepository by lazy {
        CatalogRepository(database, apiClient, sessionManager, applicationScope)
    }

    val draftStore: WorkspaceDraftStore by lazy { WorkspaceDraftStore(database, sessionManager) }

    fun homeViewModelFactory(): ViewModelProvider.Factory = object : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T =
            HomeViewModel(sessionManager) as T
    }

    fun catalogViewModelFactory(): ViewModelProvider.Factory = object : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T =
            CatalogViewModel(catalogRepository) as T
    }

    fun settingsViewModelFactory(): ViewModelProvider.Factory =
        SettingsViewModel.factory(userPreferencesRepository, sessionManager)

    fun deepLinkViewModelFactory(): ViewModelProvider.Factory = object : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T =
            DeepLinkViewModel(apiClient, sessionManager) as T
    }

    fun problemDetailViewModelFactory(problemId: Int): ViewModelProvider.Factory =
        ProblemDetailViewModel.factory(problemId, apiClient, catalogRepository, sessionManager)

    fun workspaceViewModelFactory(
        problemId: Int,
        revisionId: String,
        mode: String = "",
        problemTitle: String = "",
        problemStatement: String = "",
    ): ViewModelProvider.Factory = WorkspaceViewModel.factory(
        sessionManager = sessionManager,
        draftStore = draftStore,
        problemId = problemId,
        revisionId = revisionId,
        mode = mode,
        problemTitle = problemTitle,
        problemStatement = problemStatement,
        submissionClient = submissionClient,
    )

    fun authViewModelFactory(): ViewModelProvider.Factory = AuthViewModel.factory(apiClient, sessionManager)

    fun submissionHistoryViewModelFactory(problemId: Int? = null): ViewModelProvider.Factory =
        SubmissionHistoryViewModel.factory(submissionClient, sessionManager, problemId)

    /**
     * Resolves the active Bearer token from the session token store for every client on the shared
     * transport, so learning/tutor calls authenticate exactly like catalog/auth calls (`LBUG-08`
     * token binding) without callers threading a token by hand.
     */
    init {
        httpTransport.bindSessionTokenProvider { sessionManager.tokenStoreAccessTokenForCheck() }
        // Cold-start restore runs asynchronously on applicationScope's IO dispatcher (never runBlocking main).
        applicationScope.launch {
            runCatching { sessionExpiryGuard.restoreOnColdStart(System.currentTimeMillis()) }
        }
    }
}
