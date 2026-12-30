package dev.codenavi.app.feature.learning

enum class EditorOrientation(val wire: String) {
    PORTRAIT("portrait"),
    LANDSCAPE("landscape"),
}

enum class KeyboardType(val wire: String) {
    IME_TELEX("ime-telex-model"),
    IME_VNI("ime-vni-model"),
    HARDWARE("hardware-keyboard"),
}

enum class EditorActionPurpose { RUN, SUBMIT }

data class TouchEditorState(
    val code: String = "",
    val selectionStart: Int = 0,
    val selectionEnd: Int = 0,
    val composingStart: Int? = null,
    val composingEnd: Int? = null,
    val bufferVersion: Long = 0L,
    val imeVisible: Boolean = true,
    val fontScale: Float = 1.0f,
    val orientation: EditorOrientation = EditorOrientation.PORTRAIT,
) {
    val hasComposingRegion: Boolean get() = composingStart != null && composingEnd != null
}

data class EditorLayoutState(
    val imeVisible: Boolean,
    val imeInsetBottomPx: Int,
    val toolbarHeightPx: Int,
    val primaryActionBottomPx: Int,
    val primaryActionVisible: Boolean,
    val toolbarCoveredByIme: Boolean,
    val scrollTargetLine: Int?,
)

data class CodeSnapshot(
    val codeSnapshot: String,
    val versionSeq: Long,
    val digest: String,
    val capturedMonotonicMs: Long,
)

data class EditorActionRequest(
    val requestId: String,
    val purpose: EditorActionPurpose,
    val snapshot: CodeSnapshot,
)

data class SubmitRecord(
    val requestId: String,
    val snapshot: CodeSnapshot,
)

data class EditorResultPayload(
    val requestId: String,
    val verdict: String,
    val errorLine: Int? = null,
    val errorColumn: Int? = null,
)

data class ResultBadge(
    val badgeId: String,
    val requestId: String,
    val label: String,
    val isStale: Boolean,
    val basedOnVersion: Long,
    val digest: String,
    val codeSnapshot: String,
    val verdict: String,
    val purpose: EditorActionPurpose,
    val errorLine: Int? = null,
    val errorColumn: Int? = null,
)

data class EditorRenderView(
    val state: TouchEditorState,
    val layout: EditorLayoutState,
    val allBadges: List<ResultBadge>,
    val staleBadges: List<ResultBadge>,
)

data class JumpToErrorOutcome(
    val scrollTargetLine: Int,
    val primaryActionVisible: Boolean,
    val lastRunTriggeredSubmit: Boolean,
    val basedOnVersion: Long?,
    val versionMatched: Boolean,
    val digestMatched: Boolean,
    val movedCursor: Boolean,
    val codePreserved: Boolean,
)

data class EnterOutcome(
    val insertedNewline: Boolean,
    val committedComposing: Boolean,
    val triggeredRun: Boolean,
    val triggeredSubmit: Boolean,
)

/** Serializable immutable bundle for configuration change / process recreation. */
data class TouchEditorBundle(
    val code: String,
    val selectionStart: Int,
    val selectionEnd: Int,
    val composingStart: Int?,
    val composingEnd: Int?,
    val bufferVersion: Long,
    val imeVisible: Boolean,
    val fontScale: Float,
    val orientation: EditorOrientation,
    val badges: List<ResultBadge>,
    val submitRecords: List<SubmitRecord>,
    val imeInsetBottomPx: Int,
)
