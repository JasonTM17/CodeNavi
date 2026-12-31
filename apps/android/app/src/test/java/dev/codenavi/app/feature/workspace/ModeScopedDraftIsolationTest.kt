package dev.codenavi.app.feature.workspace

import android.app.Application
import androidx.lifecycle.SavedStateHandle
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import dev.codenavi.app.core.database.CodeNaviDatabase
import dev.codenavi.app.core.database.DraftEntity
import dev.codenavi.app.core.network.TokenBundle
import dev.codenavi.app.core.session.CacheCleaner
import dev.codenavi.app.core.session.InMemoryTokenStore
import dev.codenavi.app.core.session.SessionManager
import dev.codenavi.app.core.session.WorkCanceller
import dev.codenavi.app.core.testing.FakeApiClient
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class ModeScopedDraftIsolationTest {
    private lateinit var db: CodeNaviDatabase
    private lateinit var sessionManager: SessionManager
    private lateinit var draftStore: WorkspaceDraftStore

    @Before
    fun setUp() {
        Dispatchers.setMain(Dispatchers.Unconfined)
        val context = ApplicationProvider.getApplicationContext<Application>()
        db = Room.inMemoryDatabaseBuilder(context, CodeNaviDatabase::class.java)
            .allowMainThreadQueries()
            .build()
        sessionManager = SessionManager(
            apiClient = FakeApiClient(),
            tokenStore = InMemoryTokenStore(),
            workCanceller = WorkCanceller { },
            cacheCleaner = CacheCleaner { },
        )
        draftStore = WorkspaceDraftStore(db, sessionManager)
    }

    @After
    fun tearDown() {
        db.close()
        Dispatchers.resetMain()
    }

    private fun createVm(handle: SavedStateHandle, mode: String): WorkspaceViewModel {
        val factory = WorkspaceViewModel.factory(
            sessionManager = sessionManager,
            draftStore = draftStore,
            problemId = 101,
            revisionId = "rev-1",
            savedStateHandleProvider = { handle },
            mode = mode,
        )
        return factory.create(WorkspaceViewModel::class.java, androidx.lifecycle.viewmodel.CreationExtras.Empty)
    }

    private suspend fun awaitLoaded(vm: WorkspaceViewModel): WorkspaceUiState =
        withTimeout(10_000) { vm.uiState.first { it.loaded } }

    @Test
    fun sameAccountProblemRevisionUnderDifferentModesStayStrictlyIsolated() = runBlocking {
        sessionManager.login("account-A", tokens = TokenBundle("tok-A", "rt-A"))

        val algorithmCode = "def solve(nums):\n    return sum(nums)\n"
        val sqlCode = "SELECT SUM(value) FROM nums;"

        val vmAlgorithm = createVm(SavedStateHandle(), mode = "algorithm")
        val vmSql = createVm(SavedStateHandle(), mode = "sql")
        val vmUnscoped = createVm(SavedStateHandle(), mode = "")

        assertEquals("", awaitLoaded(vmAlgorithm).text)
        assertEquals("", awaitLoaded(vmSql).text)
        assertEquals("", awaitLoaded(vmUnscoped).text)

        vmAlgorithm.onTextChanged(algorithmCode, cursorPosition = 12, selectionEnd = 18)
        vmAlgorithm.saveNow()
        vmSql.onTextChanged(sqlCode, cursorPosition = sqlCode.length)
        vmSql.saveNow()

        // DAO queries are scoped by mode; the legacy "" mode never sees either typed draft.
        assertNull(db.draftDao().getDraft("account-A", 101, "rev-1"))
        assertNull(db.draftDao().getDraft("account-A", 101, "rev-1", ""))
        assertEquals(algorithmCode, db.draftDao().getDraft("account-A", 101, "rev-1", "algorithm")?.sourceText)
        assertEquals(sqlCode, db.draftDao().getDraft("account-A", 101, "rev-1", "sql")?.sourceText)
        assertEquals("algorithm", db.draftDao().getDraft("account-A", 101, "rev-1", "algorithm")?.mode)
        assertEquals("sql", db.draftDao().getDraft("account-A", 101, "rev-1", "sql")?.mode)

        // Process-death style fresh store: each mode restores only its own draft, cursor, and selection.
        draftStore.clearAllMemory()
        val freshStore = WorkspaceDraftStore(db, sessionManager)
        val algorithmFactory = WorkspaceViewModel.factory(
            sessionManager = sessionManager,
            draftStore = freshStore,
            problemId = 101,
            revisionId = "rev-1",
            savedStateHandleProvider = { SavedStateHandle() },
            mode = "algorithm",
        )
        val sqlFactory = WorkspaceViewModel.factory(
            sessionManager = sessionManager,
            draftStore = freshStore,
            problemId = 101,
            revisionId = "rev-1",
            savedStateHandleProvider = { SavedStateHandle() },
            mode = "sql",
        )
        val restoredAlgorithm = awaitLoaded(
            algorithmFactory.create(WorkspaceViewModel::class.java, androidx.lifecycle.viewmodel.CreationExtras.Empty),
        )
        val restoredSql = awaitLoaded(
            sqlFactory.create(WorkspaceViewModel::class.java, androidx.lifecycle.viewmodel.CreationExtras.Empty),
        )

        assertEquals("algorithm", restoredAlgorithm.mode)
        assertEquals(algorithmCode, restoredAlgorithm.text)
        assertEquals(12, restoredAlgorithm.cursorPosition)
        assertEquals(18, restoredAlgorithm.selectionEnd)

        assertEquals("sql", restoredSql.mode)
        assertEquals(sqlCode, restoredSql.text)
        assertEquals(sqlCode.length, restoredSql.cursorPosition)

        // Updating one mode never overwrites the other.
        val sqlVm2 = createVm(SavedStateHandle(), mode = "sql")
        awaitLoaded(sqlVm2)
        val updatedSql = "SELECT 42;"
        sqlVm2.onTextChanged(updatedSql, updatedSql.length)
        sqlVm2.saveNow()

        val algorithmRow = db.draftDao().getDraft("account-A", 101, "rev-1", "algorithm")
        val sqlRow = db.draftDao().getDraft("account-A", 101, "rev-1", "sql")
        assertEquals(algorithmCode, algorithmRow?.sourceText)
        assertEquals(updatedSql, sqlRow?.sourceText)

        // Explicit entity writes with the same legacy key but different modes remain separate rows.
        db.draftDao().upsertDraft(
            DraftEntity(
                accountId = "account-B",
                problemId = 101,
                revisionId = "rev-1",
                sourceText = "algo for B",
                cursorPosition = 10,
                baseVersion = "rev-1",
                updatedAtEpochMs = 10L,
                mode = "algorithm",
            ),
        )
        db.draftDao().upsertDraft(
            DraftEntity(
                accountId = "account-B",
                problemId = 101,
                revisionId = "rev-1",
                sourceText = "sql for B",
                cursorPosition = 9,
                baseVersion = "rev-1",
                updatedAtEpochMs = 11L,
                mode = "sql",
            ),
        )
        assertEquals("algo for B", db.draftDao().getDraft("account-B", 101, "rev-1", "algorithm")?.sourceText)
        assertEquals("sql for B", db.draftDao().getDraft("account-B", 101, "rev-1", "sql")?.sourceText)
        assertNull(db.draftDao().getDraft("account-B", 101, "rev-1"))
    }
}
