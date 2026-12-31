package dev.codenavi.app.feature.workspace

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.createSavedStateHandle
import androidx.lifecycle.viewModelScope
import dev.codenavi.app.core.database.CodeNaviDatabase
import dev.codenavi.app.core.database.DraftDao
import dev.codenavi.app.core.database.DraftEntity
import dev.codenavi.app.core.network.ApiException
import dev.codenavi.app.core.network.SubmissionClient
import dev.codenavi.app.core.session.SessionManager
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

data class WorkspaceUiState(
    val accountId: String,
    val problemId: Int,
    val revisionId: String,
    val text: String,
    val cursorPosition: Int,
    val selectionEnd: Int,
    val restoredFromRoom: Boolean,
    val pendingSave: Boolean,
    val dirty: Boolean,
    val loaded: Boolean = false,
    val mode: String = "",
    val problemTitle: String = "",
    val problemStatement: String = "",
    val errorMessage: String? = null,
    val submitting: Boolean = false,
)

sealed interface WorkspaceUiEffect {
    data class NavigateToProblem(val problemId: Int) : WorkspaceUiEffect

    /** One-shot navigation to submission history after a successful submit action. */
    data class NavigateToHistory(val problemId: Int) : WorkspaceUiEffect
    data class ShowMessage(val messageKey: String) : WorkspaceUiEffect
}

/**
 * Write-through Room draft store with a small in-memory mirror for rotation safety before fsync.
 * Process death drops memoryDrafts -> fresh ViewModel must read Room, keyed by current session accountId.
 */
class WorkspaceDraftStore(private val database: CodeNaviDatabase) {
    private val draftDao = database.draftDao()
    private val memoryDrafts = ConcurrentHashMap<String, DraftEntity>()
    private val lock = Mutex()

    private fun key(accountId: String, mode: String, problemId: Int, revisionId: String) =
        "$accountId|$mode|$problemId|$revisionId"

    suspend fun loadForAccount(
        accountId: String,
        problemId: Int,
        revisionId: String,
        mode: String = "",
    ): Pair<DraftEntity?, Boolean> = lock.withLock {
        val key = key(accountId, mode, problemId, revisionId)
        val mem = memoryDrafts[key]
        if (mem != null) mem to false else draftDao.getDraft(accountId, problemId, revisionId, mode) to true
    }

    suspend fun save(draft: DraftEntity): Unit = lock.withLock {
        memoryDrafts[key(draft.accountId, draft.mode, draft.problemId, draft.revisionId)] = draft
        draftDao.upsertDraft(draft)
    }

    fun clearInMemoryForAccount(accountId: String) {
        val prefix = "$accountId|"
        memoryDrafts.keys.filter { it.startsWith(prefix) }.forEach { memoryDrafts.remove(it) }
    }

    fun clearAllMemory() {
        memoryDrafts.clear()
    }
}

class WorkspaceViewModel(
    private val savedStateHandle: SavedStateHandle,
    private val sessionManager: SessionManager,
    private val draftStore: WorkspaceDraftStore,
    private val problemId: Int,
    private val revisionId: String,
    private val clock: () -> Long = { System.currentTimeMillis() },
    private val mode: String = "",
    private val problemTitle: String = "",
    private val problemStatement: String = "",
    private val submissionClient: SubmissionClient? = null,
    private val idempotencyKeyFactory: () -> String = { java.util.UUID.randomUUID().toString() },
) : ViewModel() {
    private val currentAccountId: String
        get() = sessionManager.currentSession?.accountId ?: GUEST_DRAFT_ACCOUNT

    private val _uiState: MutableStateFlow<WorkspaceUiState>
    val uiState: StateFlow<WorkspaceUiState>

    private val _effects = Channel<WorkspaceUiEffect>(Channel.BUFFERED)
    val effects = _effects.receiveAsFlow()

    private var initialized = false

    init {
        val handleAccount = savedStateHandle.get<String>(KEY_ACCOUNT_ID)
        val handleProblem = savedStateHandle.get<Int>(KEY_PROBLEM_ID)
        val handleRevision = savedStateHandle.get<String>(KEY_REVISION_ID)
        val handleMode = savedStateHandle.get<String>(KEY_MODE) ?: ""
        // Security: only reuse handle key identifiers if they match the current session account and target.
        val sameKey = handleAccount == currentAccountId &&
            handleProblem == problemId &&
            handleRevision == revisionId &&
            handleMode == mode

        val savedCursor = if (sameKey) savedStateHandle.get<Int>(KEY_CURSOR) else null
        val initialCursor = (savedCursor ?: 0).coerceAtLeast(0)

        _uiState = MutableStateFlow(
            WorkspaceUiState(
                accountId = currentAccountId,
                problemId = problemId,
                revisionId = revisionId,
                text = "",
                cursorPosition = initialCursor,
                selectionEnd = initialCursor,
                restoredFromRoom = false,
                pendingSave = false,
                dirty = false,
                mode = mode,
                problemTitle = problemTitle,
                problemStatement = problemStatement,
            ),
        )
        uiState = _uiState.asStateFlow()

        savedStateHandle[KEY_ACCOUNT_ID] = currentAccountId
        savedStateHandle[KEY_PROBLEM_ID] = problemId
        savedStateHandle[KEY_REVISION_ID] = revisionId
        savedStateHandle[KEY_MODE] = mode

        // Text is NEVER sourced from SavedStateHandle. Load from memory mirror (rotation) or Room (process death).
        viewModelScope.launch {
            val (draft, fromRoom) = draftStore.loadForAccount(currentAccountId, problemId, revisionId, mode)
            if (!initialized) {
                if (draft != null && !_uiState.value.dirty) {
                    val restoredCursor = draft.cursorPosition.coerceIn(0, draft.sourceText.length)
                    val end = if (draft.selectionEnd in 0..draft.sourceText.length) draft.selectionEnd else restoredCursor
                    _uiState.value = _uiState.value.copy(
                        text = draft.sourceText,
                        cursorPosition = restoredCursor,
                        selectionEnd = end,
                        restoredFromRoom = fromRoom,
                        loaded = true,
                    )
                } else {
                    _uiState.value = _uiState.value.copy(loaded = true)
                }
            }
            initialized = true
        }
    }

    fun onTextChanged(newText: String, cursorPosition: Int, selectionEnd: Int = cursorPosition) {
        val clamped = cursorPosition.coerceIn(0, newText.length)
        val clampedEnd = selectionEnd.coerceIn(0, newText.length)
        val next = _uiState.value.copy(
            text = newText,
            cursorPosition = clamped,
            selectionEnd = clampedEnd,
            dirty = true,
            pendingSave = true,
        )
        _uiState.value = next
        savedStateHandle[KEY_CURSOR] = clamped
        savedStateHandle[KEY_PENDING_SAVE] = true
        persistNow()
    }

    fun onCursorMoved(cursorPosition: Int) {
        val s = _uiState.value
        val clamped = cursorPosition.coerceIn(0, s.text.length)
        _uiState.value = s.copy(cursorPosition = clamped, selectionEnd = clamped)
        savedStateHandle[KEY_CURSOR] = clamped
        persistNow()
    }

    fun onError(message: String) {
        _uiState.value = _uiState.value.copy(errorMessage = message)
    }

    fun clearError() {
        _uiState.value = _uiState.value.copy(errorMessage = null)
    }

    fun persistNow() {
        viewModelScope.launch { saveNow() }
    }

    suspend fun saveNow() {
        val s = _uiState.value
        if (!s.dirty && !s.pendingSave) return
        val entity = DraftEntity(
            accountId = s.accountId,
            problemId = s.problemId,
            revisionId = s.revisionId,
            sourceText = s.text,
            cursorPosition = s.cursorPosition,
            baseVersion = revisionId,
            updatedAtEpochMs = clock(),
            selectionEnd = s.selectionEnd,
            mode = s.mode,
        )
        draftStore.save(entity)
        if (_uiState.value.text == entity.sourceText &&
            _uiState.value.cursorPosition == entity.cursorPosition &&
            _uiState.value.selectionEnd == entity.selectionEnd
        ) {
            _uiState.value = _uiState.value.copy(dirty = false, pendingSave = false)
        }
        savedStateHandle[KEY_PENDING_SAVE] = false
    }

    fun onSubmitSucceededNavigateToHistory() {
        // Emitted ONLY in response to a one-shot user action, never in init or state collection.
        _effects.trySend(WorkspaceUiEffect.NavigateToHistory(problemId))
    }

    /**
     * Real submit: `POST /codenavi/api/v1/submissions`. Guards the empty draft, requires a signed-in
     * session, sends the mode-appropriate canonical runtime and maps HTTP failures to UI copy keys.
     */
    fun submit() {
        val state = _uiState.value
        if (state.submitting) return
        if (state.text.isBlank()) {
            _effects.trySend(WorkspaceUiEffect.ShowMessage("error.generic"))
            return
        }
        val client = submissionClient
        if (client == null) {
            _effects.trySend(WorkspaceUiEffect.ShowMessage("error.judge.paused"))
            return
        }
        if (sessionManager.currentSession == null) {
            _effects.trySend(WorkspaceUiEffect.ShowMessage("error.auth.required"))
            return
        }
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(submitting = true, errorMessage = null)
            val result = runCatching {
                client.submit(
                    problemId = problemId,
                    revisionId = revisionId,
                    runtimeId = runtimeForMode(mode),
                    source = state.text,
                    idempotencyKey = idempotencyKeyFactory(),
                )
            }
            _uiState.value = _uiState.value.copy(submitting = false)
            result.fold(
                onSuccess = { _effects.trySend(WorkspaceUiEffect.NavigateToHistory(it.problemId)) },
                onFailure = { error ->
                    val key = if (error is ApiException) {
                        dev.codenavi.app.core.model.ErrorMapper.messageKeyFor(error.code)
                    } else {
                        "error.network.offline"
                    }
                    _effects.trySend(WorkspaceUiEffect.ShowMessage(key))
                },
            )
        }
    }

    companion object {
        /** Canonical runtime per problem mode when the workspace has no language picker yet. */
        fun runtimeForMode(mode: String): String = when (mode) {
            "sql_query" -> "postgresql"
            "design_pattern" -> "java"
            "system_design" -> "sysdesign_sim"
            else -> "python"
        }

        const val HISTORY_ROUTE = "history"
        const val KEY_ACCOUNT_ID = "draft.accountId"
        const val KEY_PROBLEM_ID = "draft.problemId"
        const val KEY_REVISION_ID = "draft.revisionId"
        const val KEY_MODE = "draft.mode"
        const val KEY_CURSOR = "draft.cursorPosition"
        const val KEY_PENDING_SAVE = "draft.pendingSave"
        const val GUEST_DRAFT_ACCOUNT = DraftDao.GUEST_DRAFT_ACCOUNT_KEY

        fun factory(
            sessionManager: SessionManager,
            draftStore: WorkspaceDraftStore,
            problemId: Int,
            revisionId: String,
            clock: () -> Long = { System.currentTimeMillis() },
            savedStateHandleProvider: (() -> SavedStateHandle)? = null,
            mode: String = "",
            problemTitle: String = "",
            problemStatement: String = "",
            submissionClient: SubmissionClient? = null,
            idempotencyKeyFactory: () -> String = { java.util.UUID.randomUUID().toString() },
        ): ViewModelProvider.Factory = object : ViewModelProvider.Factory {
            @Suppress("UNCHECKED_CAST")
            override fun <T : ViewModel> create(modelClass: Class<T>, extras: androidx.lifecycle.viewmodel.CreationExtras): T {
                val handle: SavedStateHandle = savedStateHandleProvider?.invoke()
                    ?: extras.createSavedStateHandle()
                return WorkspaceViewModel(
                    handle,
                    sessionManager,
                    draftStore,
                    problemId,
                    revisionId,
                    clock,
                    mode,
                    problemTitle,
                    problemStatement,
                    submissionClient,
                    idempotencyKeyFactory,
                ) as T
            }
        }
    }
}
