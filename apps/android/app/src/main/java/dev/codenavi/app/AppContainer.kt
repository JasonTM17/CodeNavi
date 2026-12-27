package dev.codenavi.app

import android.app.Application
import androidx.lifecycle.ViewModelProvider
import androidx.room.Room
import androidx.work.WorkManager
import dev.codenavi.app.core.database.CodeNaviDatabase
import dev.codenavi.app.core.database.ALL_MIGRATIONS
import dev.codenavi.app.core.network.ApiClient
import dev.codenavi.app.core.network.OkHttpApiClient
import dev.codenavi.app.core.session.CacheCleaner
import dev.codenavi.app.core.session.KeystoreTokenStore
import dev.codenavi.app.core.session.SessionManager
import dev.codenavi.app.core.session.TokenStore
import dev.codenavi.app.core.session.WorkManagerCanceller
import dev.codenavi.app.data.catalog.CatalogRepository
import dev.codenavi.app.feature.catalog.CatalogViewModel
import dev.codenavi.app.feature.workspace.WorkspaceDraftStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob

/**
 * Manual dependency injection container (Hilt deferred: NOT_IMPLEMENTED for foundation wave to keep
 * KSP/Built-in Kotlin surface minimal and avoid DI graph coupling in tests).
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

    val tokenStore: TokenStore = KeystoreTokenStore(application)

    val apiClient: ApiClient = OkHttpApiClient(baseUrl = BuildConfigApiBaseUrl.value)

    val sessionManager: SessionManager = SessionManager(
        apiClient = apiClient,
        tokenStore = tokenStore,
        workCanceller = WorkManagerCanceller(WorkManager.getInstance(application)),
        cacheCleaner = CacheCleaner { _ -> /* OkHttp cache disabled for session JSON (no-store policy) */ },
        onAccountDataCleared = { oldAccountId ->
            database.catalogDao().deleteByAccount(oldAccountId)
            database.draftDao().clearGuestDrafts()
            draftStore.clearInMemoryForAccount(oldAccountId)
        },
    )

    val catalogRepository: CatalogRepository by lazy {
        CatalogRepository(database, apiClient, sessionManager, applicationScope)
    }

    val draftStore: WorkspaceDraftStore by lazy { WorkspaceDraftStore(database) }

    fun catalogViewModelFactory(): ViewModelProvider.Factory = object : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : androidx.lifecycle.ViewModel> create(modelClass: Class<T>): T =
            CatalogViewModel(catalogRepository) as T
    }
}

private object BuildConfigApiBaseUrl {
    const val value = "https://codenavi.example.edu.vn"
}
