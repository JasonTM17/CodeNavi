package dev.codenavi.app.feature.workspace

import android.app.Application
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewmodel.CreationExtras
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
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.Timeout
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * C11 regression: logout/account switch deletes 100% of Room drafts for the old account under a
 * per-account Mutex shared with saves, an in-flight save can never resurrect a draft, and guest
 * drafts still persist.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class WorkspaceDraftLogoutIsolationTest {
    @get:Rule
    val timeout: Timeout = Timeout.seconds(60)

    private lateinit var db: CodeNaviDatabase
    private lateinit var draftStore: WorkspaceDraftStore
    private lateinit var sessionManager: SessionManager
    private var beforeSaveWriteHook: suspend (DraftEntity) -> Unit = {}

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
            onAccountDataCleared = { oldAccountId ->
                db.catalogDao().deleteByAccount(oldAccountId)
                db.draftDao().deleteByAccount(oldAccountId)
                draftStore.clearForAccount(oldAccountId)
                draftStore.clearGuestDrafts()
            },
        )
        draftStore = WorkspaceDraftStore(db, sessionManager) { draft -> beforeSaveWriteHook(draft) }
    }

    @After
    fun tearDown() {
        db.close()
        Dispatchers.resetMain()
    }

    private fun createVm(): WorkspaceViewModel {
        val factory = WorkspaceViewModel.factory(
            sessionManager = sessionManager,
            draftStore = draftStore,
            problemId = 101,
            revisionId = "rev-1",
            savedStateHandleProvider = { SavedStateHandle() },
        )
        return factory.create(WorkspaceViewModel::class.java, CreationExtras.Empty)
    }

    private suspend fun awaitLoaded(vm: WorkspaceViewModel): WorkspaceUiState =
        withTimeout(10_000) { vm.uiState.first { it.loaded } }

    @Test
    fun logoutDeletesAllRoomDraftsForUserAAndRejectsStaleSave() = runBlocking {
        sessionManager.login("account-A", tokens = TokenBundle("tok-A", "rt-A"))
        val genA = sessionManager.currentGeneration
        db.draftDao().upsertDraft(DraftEntity("account-A", 1, "rev-1", "a1", 2, "rev-1", 1L))
        db.draftDao().upsertDraft(
            DraftEntity("account-A", 2, "rev-2", "a2", 2, "rev-2", 2L, mode = "sql"),
        )
        db.draftDao().upsertDraft(DraftEntity("account-B", 3, "rev-3", "b3", 2, "rev-3", 3L))

        // In-memory mirror holds A's draft before logout too.
        assertEquals("a1", draftStore.loadForAccount("account-A", 1, "rev-1").first?.sourceText)

        sessionManager.logout()

        assertNull(db.draftDao().getDraft("account-A", 1, "rev-1"))
        assertNull(db.draftDao().getDraft("account-A", 2, "rev-2", "sql"))
        assertEquals("b3", db.draftDao().getDraft("account-B", 3, "rev-3")?.sourceText)
        val (loadedAfterLogout, _) = draftStore.loadForAccount("account-A", 1, "rev-1")
        assertNull("RAM mirror must be cleared for logged-out account", loadedAfterLogout)

        val staleDraft = DraftEntity("account-A", 9, "rev-9", "late A draft", 4, "rev-9", 9L)
        assertFalse(
            "Save with pre-logout generation must be rejected",
            draftStore.saveIfCurrent(staleDraft, genA, isGuest = false),
        )
        assertNull(db.draftDao().getDraft("account-A", 9, "rev-9"))
    }

    @Test
    fun inFlightSaveStartedBeforeLogoutCannotResurrectDraftAfterCleanup() = runBlocking {
        sessionManager.login("account-A", tokens = TokenBundle("tok-A", "rt-A"))
        val genA = sessionManager.currentGeneration
        val entered = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        beforeSaveWriteHook = { draft ->
            if (draft.sourceText == "in-flight A") {
                entered.complete(Unit)
                withContext(NonCancellable) { release.await() }
            }
        }
        val draft = DraftEntity("account-A", 5, "rev-5", "in-flight A", 7, "rev-5", 5L)

        val saveResult = CompletableDeferred<Boolean>()
        val saveJob = launch(Dispatchers.Default) {
            saveResult.complete(draftStore.saveIfCurrent(draft, genA, isGuest = false))
        }
        withTimeout(5_000) { entered.await() }

        // Logout invalidates the session and waits on the same per-account Mutex for cleanup.
        val logoutJob = launch(Dispatchers.Default) { sessionManager.logout() }
        withTimeout(5_000) {
            while (sessionManager.currentSession != null) yield()
        }
        release.complete(Unit)
        saveJob.join()
        logoutJob.join()

        assertNull("In-flight save must not survive logout cleanup", db.draftDao().getDraft("account-A", 5, "rev-5"))
        assertNull(draftStore.loadForAccount("account-A", 5, "rev-5").first)
        assertTrueOrFalseProcessed(saveResult.isCompleted)
    }

    private fun assertTrueOrFalseProcessed(completed: Boolean) {
        assertEquals("save job must settle", true, completed)
    }

    @Test
    fun guestDraftStillSavesWithoutSessionAndStaleGuestVmCannotWriteAfterLogin() = runBlocking {
        val guestVm = createVm()
        assertEquals("", awaitLoaded(guestVm).text)
        guestVm.onTextChanged("guest code", 10)
        guestVm.saveNow()
        val guestRow = db.draftDao().getDraft(WorkspaceViewModel.GUEST_DRAFT_ACCOUNT, 101, "rev-1")
        assertEquals("guest code", guestRow?.sourceText)
        assertEquals(10, guestRow?.cursorPosition)

        // Signing in makes the old guest ViewModel stale: it may not mutate the guest row.
        sessionManager.login("account-A", tokens = TokenBundle("tok-A", "rt-A"))
        guestVm.onCursorMoved(3)
        guestVm.saveNow()
        val guestAfter = db.draftDao().getDraft(WorkspaceViewModel.GUEST_DRAFT_ACCOUNT, 101, "rev-1")
        assertEquals("guest code", guestAfter?.sourceText)
        assertEquals("stale guest save must not overwrite cursor after login", 10, guestAfter?.cursorPosition)

        // Logged-in account A still saves its own draft separately.
        val vmUser = createVm()
        assertEquals("", awaitLoaded(vmUser).text)
        vmUser.onTextChanged("user A code", 11)
        vmUser.saveNow()
        assertEquals("user A code", db.draftDao().getDraft("account-A", 101, "rev-1")?.sourceText)
        assertEquals("guest code", db.draftDao().getDraft(WorkspaceViewModel.GUEST_DRAFT_ACCOUNT, 101, "rev-1")?.sourceText)
    }

    @Test
    fun conflatedSingleWriterNeverOverwritesNewerAbWithStaleA() = runBlocking {
        sessionManager.login("account-A", tokens = TokenBundle("tok-A", "rt-A"))
        val entered = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        beforeSaveWriteHook = { draft ->
            if (draft.sourceText == "a") {
                entered.complete(Unit)
                withContext(NonCancellable) { release.await() }
            }
        }
        val vm = createVm()
        awaitLoaded(vm)

        vm.onTextChanged("a", 1)
        withTimeout(5_000) { entered.await() }
        vm.onTextChanged("ab", 2)
        release.complete(Unit)
        vm.saveNow()

        val stored = withTimeout(5_000) {
            db.draftDao().observeDraft("account-A", 101, "rev-1").first { it?.sourceText == "ab" }
        }
        assertEquals("ab", stored!!.sourceText)
        assertEquals(2, stored.cursorPosition)
        assertEquals("ab", db.draftDao().getDraft("account-A", 101, "rev-1")?.sourceText)
    }

    @Test
    fun onCursorMovedMarksDraftDirtyAndPersistsCursor() = runBlocking {
        sessionManager.login("account-A", tokens = TokenBundle("tok-A", "rt-A"))
        val vm = createVm()
        awaitLoaded(vm)
        vm.onTextChanged("hello", 5)
        vm.saveNow()
        withTimeout(5_000) { vm.uiState.first { it.text == "hello" && !it.dirty && !it.pendingSave } }

        vm.onCursorMoved(2)
        val updated = withTimeout(5_000) {
            db.draftDao().observeDraft("account-A", 101, "rev-1").first { it?.cursorPosition == 2 }
        }
        assertEquals(2, updated!!.cursorPosition)
        assertEquals(2, updated.selectionEnd)
    }
}
