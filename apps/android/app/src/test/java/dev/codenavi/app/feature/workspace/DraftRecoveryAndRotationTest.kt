package dev.codenavi.app.feature.workspace

import android.app.Application
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewmodel.CreationExtras
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import dev.codenavi.app.core.database.CodeNaviDatabase
import dev.codenavi.app.core.network.TokenBundle
import dev.codenavi.app.core.session.InMemoryTokenStore
import dev.codenavi.app.core.session.SessionManager
import dev.codenavi.app.core.session.WorkCanceller
import dev.codenavi.app.core.session.CacheCleaner
import dev.codenavi.app.core.testing.FakeApiClient
import java.util.Collections
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.Timeout
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class DraftRecoveryAndRotationTest {
    @get:Rule
    val timeout: Timeout = Timeout.seconds(60)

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
        val fakeApi = FakeApiClient()
        sessionManager = SessionManager(
            apiClient = fakeApi,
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

    private fun createVm(
        handle: SavedStateHandle,
        store: WorkspaceDraftStore = draftStore,
    ): WorkspaceViewModel {
        val factory = WorkspaceViewModel.factory(
            sessionManager = sessionManager,
            draftStore = store,
            problemId = 101,
            revisionId = "rev-1",
            savedStateHandleProvider = { handle },
        )
        return factory.create(WorkspaceViewModel::class.java, CreationExtras.Empty)
    }

    private suspend fun awaitLoaded(vm: WorkspaceViewModel): WorkspaceUiState =
        withTimeout(10_000) { vm.uiState.first { it.loaded } }

    @Test
    fun tc76RotateTwiceThenProcessDeathRestoresTextAndCursorWithZeroReplayAndNoCrossAccountLeak() = runBlocking {
        sessionManager.login("account-A", tokens = TokenBundle("tok-A", "rt-A"))

        val sharedHandle = SavedStateHandle(
            initialState = mapOf(
                WorkspaceViewModel.KEY_PROBLEM_ID to 101,
                WorkspaceViewModel.KEY_REVISION_ID to "rev-1",
            ),
        )

        // --- 1. Initial typing with cursor at position P ---
        val source1 = "fun tongHaiSo(a: Int, b: Int): Int {\n    return a + b\n}\n"
        val cursorP1 = source1.indexOf("return") + 4
        val vm1 = createVm(sharedHandle)
        assertTrue("Initial load from empty draft store completes", awaitLoaded(vm1).text.isEmpty())

        val effects1 = Collections.synchronizedList(mutableListOf<WorkspaceUiEffect>())
        val collectJob1 = CoroutineScopeHolder.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            vm1.effects.collect { effects1.add(it) }
        }

        vm1.onTextChanged(source1, cursorP1)
        vm1.saveNow() // guarantee Room persistence before triggering user navigation
        assertEquals(cursorP1, vm1.uiState.value.cursorPosition)

        // One-shot navigation action (only fired by user action, never by state collection).
        vm1.onSubmitSucceededNavigateToHistory()
        val historyNavs = effects1.filterIsInstance<WorkspaceUiEffect.NavigateToHistory>()
        assertEquals("Submit success navigates to history, not problemId+1", 1, historyNavs.size)
        assertEquals(101, historyNavs.single().problemId)
        assertEquals(0, effects1.count { it is WorkspaceUiEffect.NavigateToProblem })

        // --- 2. Rotate 1: recreate ViewModel via ViewModelFactory with SAME SavedStateHandle ---
        val vm2 = createVm(sharedHandle)
        val effects2 = Collections.synchronizedList(mutableListOf<WorkspaceUiEffect>())
        val collectJob2 = CoroutineScopeHolder.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            vm2.effects.collect { effects2.add(it) }
        }
        val rotated1 = awaitLoaded(vm2)
        assertEquals(source1, rotated1.text)
        assertEquals("Cursor preserved across rotation 1", cursorP1, rotated1.cursorPosition)
        assertEquals(0, effects2.count { it is WorkspaceUiEffect.NavigateToProblem })
        assertEquals("History navigation must not replay on rotation", 0, effects2.count { it is WorkspaceUiEffect.NavigateToHistory })

        // Edit again in rotated ViewModel (new cursor position P2).
        val source2 = source1 + "// dong them sau xoay man hinh\n"
        val cursorP2 = source2.length - 5
        vm2.onTextChanged(source2, cursorP2)
        vm2.saveNow()
        assertEquals(cursorP2, vm2.uiState.value.cursorPosition)

        // --- 3. Rotate 2: recreate again with same SavedStateHandle ---
        val vm3 = createVm(sharedHandle)
        val effects3 = Collections.synchronizedList(mutableListOf<WorkspaceUiEffect>())
        val collectJob3 = CoroutineScopeHolder.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            vm3.effects.collect { effects3.add(it) }
        }
        val rotated2 = awaitLoaded(vm3)
        assertEquals(source2, rotated2.text)
        assertEquals("Cursor preserved across rotation 2", cursorP2, rotated2.cursorPosition)
        assertEquals(0, effects2.count { it is WorkspaceUiEffect.NavigateToProblem })
        assertEquals(0, effects3.count { it is WorkspaceUiEffect.NavigateToProblem })
        assertEquals(0, effects3.count { it is WorkspaceUiEffect.NavigateToHistory })

        // --- 4. Process death: brand-new VM, brand-new store (empty memory mirror), fresh handle with ONLY keys ---
        draftStore.clearAllMemory()
        val freshProcessStore = WorkspaceDraftStore(db, sessionManager) // fresh instance shares zero memory with pre-death store
        val freshHandleOnlyKeys = SavedStateHandle(
            initialState = mapOf(
                WorkspaceViewModel.KEY_ACCOUNT_ID to "account-A",
                WorkspaceViewModel.KEY_PROBLEM_ID to 101,
                WorkspaceViewModel.KEY_REVISION_ID to "rev-1",
                // Intentionally NO cursor key and NO text in SavedStateHandle:
            ),
        )
        assertNull(freshHandleOnlyKeys.get<Int>(WorkspaceViewModel.KEY_CURSOR))
        assertEquals(3, freshHandleOnlyKeys.keys().size)

        val vmAfterDeath = createVm(freshHandleOnlyKeys, freshProcessStore)
        val effectsAfterDeath = Collections.synchronizedList(mutableListOf<WorkspaceUiEffect>())
        val collectJob4 = CoroutineScopeHolder.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            vmAfterDeath.effects.collect { effectsAfterDeath.add(it) }
        }
        val restored = withTimeout(10_000) {
            vmAfterDeath.uiState.first { it.loaded && it.text.isNotEmpty() }
        }
        assertEquals("Exact text restored from Room after process death", source2, restored.text)
        assertEquals("Exact cursor restored from Room after process death", cursorP2, restored.cursorPosition)
        assertTrue("Must be sourced from Room, not SavedStateHandle", restored.restoredFromRoom)
        assertEquals(0, effectsAfterDeath.size)

        // SavedStateHandle must never hold the draft body text or any tokens.
        for (key in sharedHandle.keys()) {
            val value = sharedHandle.get<Any>(key)
            assertTrue(key.startsWith("draft."))
            assertTrue("SavedStateHandle only holds primitive identifiers/cursor", value is String || value is Int || value is Boolean)
        }

        // --- 5. Account B on same device opens same problemId: sees 0 text/cursor from A ---
        sessionManager.login("account-B", tokens = TokenBundle("tok-B", "rt-B"))
        val storeB = WorkspaceDraftStore(db, sessionManager)
        val handleB = SavedStateHandle(
            initialState = mapOf(
                WorkspaceViewModel.KEY_ACCOUNT_ID to "account-B",
                WorkspaceViewModel.KEY_PROBLEM_ID to 101,
                WorkspaceViewModel.KEY_REVISION_ID to "rev-1",
            ),
        )
        val vmB = createVm(handleB, storeB)
        val stateB = awaitLoaded(vmB)
        assertEquals("account-B", stateB.accountId)
        assertEquals("B must see empty draft, never A's text", "", stateB.text)
        assertEquals("B must not inherit A's cursor", 0, stateB.cursorPosition)
        assertFalse(stateB.text.contains("tongHaiSo"))

        // Direct DAO cross-account checks.
        assertNull(db.draftDao().getDraft("account-B", 101, "rev-1"))
        assertEquals(source2, db.draftDao().getDraft("account-A", 101, "rev-1")?.sourceText)
        assertEquals(cursorP2, db.draftDao().getDraft("account-A", 101, "rev-1")?.cursorPosition)

        // B writes own draft; switching back to A never shows B's draft.
        vmB.onTextChanged("val bOnly = 1", 9)
        vmB.saveNow()
        sessionManager.login("account-A", tokens = TokenBundle("tok-A-2", "rt-A-2"))
        val vmA2 = createVm(SavedStateHandle(), WorkspaceDraftStore(db, sessionManager))
        val stateA2 = awaitLoaded(vmA2)
        assertEquals(source2, stateA2.text)
        assertEquals(cursorP2, stateA2.cursorPosition)
        assertEquals("val bOnly = 1", db.draftDao().getDraft("account-B", 101, "rev-1")?.sourceText)

        collectJob1.cancel()
        collectJob2.cancel()
        collectJob3.cancel()
        collectJob4.cancel()
    }

    @Test
    fun inFlightDraftSaveFromAccountAAlwaysWritesUnderAccountAKeyNeverAccountB() = runBlocking {
        sessionManager.login("account-A", tokens = TokenBundle("tok-A", "rt-A"))
        val vmA = createVm(SavedStateHandle())
        awaitLoaded(vmA)

        val textA = "draft thuoc A trong luc doi phien"
        vmA.onTextChanged(textA, textA.length)

        // Switch account BEFORE pending save coroutine is explicitly flushed.
        sessionManager.login("account-B", tokens = TokenBundle("tok-B", "rt-B"))
        vmA.saveNow()

        assertNull("A's in-flight draft text must never land under B's accountId", db.draftDao().getDraft("account-B", 101, "rev-1"))
        assertEquals(textA, db.draftDao().getDraft("account-A", 101, "rev-1")?.sourceText)

        val vmB = createVm(SavedStateHandle(), WorkspaceDraftStore(db, sessionManager))
        assertEquals("", awaitLoaded(vmB).text)
    }

    @Test
    fun onSubmitSucceededNavigatesToHistoryForSameProblemWithoutProblemPlusOne() = runBlocking {
        sessionManager.login("account-A", tokens = TokenBundle("tok-A", "rt-A"))
        val vm = createVm(SavedStateHandle())
        awaitLoaded(vm)

        val collected = Collections.synchronizedList(mutableListOf<WorkspaceUiEffect>())
        val scope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.Unconfined + kotlinx.coroutines.SupervisorJob())
        val job = scope.launch(start = kotlinx.coroutines.CoroutineStart.UNDISPATCHED) { vm.effects.collect { collected.add(it) } }

        vm.onSubmitSucceededNavigateToHistory()

        assertEquals(1, collected.size)
        assertEquals(WorkspaceUiEffect.NavigateToHistory(problemId = 101), collected.single())
        assertTrue(collected.none { it is WorkspaceUiEffect.NavigateToProblem })

        // A brand-new collector on a recreated VM sees zero replayed navigation effects.
        val vm2 = createVm(SavedStateHandle())
        awaitLoaded(vm2)
        val collected2 = Collections.synchronizedList(mutableListOf<WorkspaceUiEffect>())
        val job2 = scope.launch(start = kotlinx.coroutines.CoroutineStart.UNDISPATCHED) { vm2.effects.collect { collected2.add(it) } }
        kotlinx.coroutines.delay(10)
        assertTrue(collected2.isEmpty())

        job.cancel()
        job2.cancel()
        scope.cancel()
    }

    private object CoroutineScopeHolder {
        val scope = kotlinx.coroutines.CoroutineScope(Dispatchers.Main + kotlinx.coroutines.SupervisorJob())
    }
}
