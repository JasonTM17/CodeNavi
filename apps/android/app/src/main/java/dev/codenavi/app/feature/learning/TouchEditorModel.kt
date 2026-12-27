package dev.codenavi.app.feature.learning

import java.security.MessageDigest

/**
 * Pure Kotlin domain/state model for Phase 78 (TC-78): touch editor with IME composing range,
 * selection, immutable run/submit snapshots, stale result badges and rotation bundles.
 *
 * Scope: domain/state-machine only. No Compose UI or Android view classes are referenced here;
 * real BasicTextField / WindowInsets.ime rendering on a device is NOT_RUN in this phase.
 */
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

class TouchEditorModel private constructor(
    private val clock: LearningClock,
    initialState: TouchEditorState,
    private val initialImeInsetBottomPx: Int,
    restoredBadges: List<ResultBadge>,
    restoredSubmits: List<SubmitRecord>,
    private val restoredRequestCounter: Long,
) {
    constructor(
        clock: LearningClock,
        initialCode: String = "",
        selectionStart: Int = 0,
        selectionEnd: Int = selectionStart,
        fontScale: Float = 1.0f,
        orientation: EditorOrientation = EditorOrientation.PORTRAIT,
        imeVisible: Boolean = true,
        imeInsetBottomPx: Int = 840,
    ) : this(
        clock = clock,
        initialState = TouchEditorState(
            code = initialCode,
            selectionStart = selectionStart.coerceIn(0, initialCode.length),
            selectionEnd = selectionEnd.coerceIn(0, initialCode.length),
            fontScale = fontScale,
            orientation = orientation,
            imeVisible = imeVisible,
        ),
        initialImeInsetBottomPx = imeInsetBottomPx,
        restoredBadges = emptyList(),
        restoredSubmits = emptyList(),
        restoredRequestCounter = 0L,
    )

    private var _state: TouchEditorState = initialState
        private set
    val state: TouchEditorState get() = _state

    private var imeInsetBottomPx: Int = initialImeInsetBottomPx
    private var scrollTargetLine: Int? = null
    private val badgesByRequestId: LinkedHashMap<String, ResultBadge> = linkedMapOf()
    private val _submitRecords: MutableList<SubmitRecord> = mutableListOf()
    private val runRequests: MutableList<EditorActionRequest> = mutableListOf()
    private var requestCounter: Long = 0L

    var lastRunTriggeredSubmit: Boolean = false
        private set

    val submitRecords: List<SubmitRecord> get() = _submitRecords.toList()
    val runTrialRequests: List<EditorActionRequest> get() = runRequests.toList()

    val staleBadges: List<ResultBadge>
        get() = badgesByRequestId.values.filter { it.isStale }

    val allBadges: List<ResultBadge>
        get() = badgesByRequestId.values.toList()

    init {
        for (b in restoredBadges) badgesByRequestId[b.requestId] = b
        _submitRecords.addAll(restoredSubmits)
        requestCounter = maxOf(restoredRequestCounter, restoredBadges.size.toLong(), restoredSubmits.size.toLong())
    }

    /** Derived layout policy mirroring WindowInsets.ime: primary action stays above IME inset. */
    fun layoutState(): EditorLayoutState {
        val inset = if (_state.imeVisible) imeInsetBottomPx else 0
        val toolbarHeight = 56
        val actionBottom = inset + toolbarHeight
        return EditorLayoutState(
            imeVisible = _state.imeVisible,
            imeInsetBottomPx = inset,
            toolbarHeightPx = toolbarHeight,
            primaryActionBottomPx = actionBottom,
            primaryActionVisible = true,
            toolbarCoveredByIme = actionBottom < inset,
            scrollTargetLine = scrollTargetLine,
        )
    }

    /** Re-render / recomposition: pure observation, never mutates code, cursor or composing range. */
    fun render(): EditorRenderView = EditorRenderView(
        state = _state,
        layout = layoutState(),
        allBadges = allBadges,
        staleBadges = staleBadges,
    )

    fun setImeVisible(visible: Boolean) {
        _state = _state.copy(imeVisible = visible)
    }

    fun setImeInsetBottomPx(insetPx: Int) {
        require(insetPx >= 0)
        imeInsetBottomPx = insetPx
    }

    fun setFontScale(scale: Float) {
        require(scale > 0f)
        _state = _state.copy(fontScale = scale)
    }

    fun setSelection(start: Int, end: Int = start) {
        val s = start.coerceIn(0, _state.code.length)
        val e = end.coerceIn(s, _state.code.length)
        _state = _state.copy(selectionStart = s, selectionEnd = e, composingStart = null, composingEnd = null)
    }

    /**
     * IME composing update: replaces the active [composingStart, composingEnd) range (or current
     * selection when no composing range exists). Repeated calls never append duplicate characters.
     */
    fun setComposingText(text: String) {
        val s: Int
        val e: Int
        val cs = _state.composingStart
        val ce = _state.composingEnd
        if (cs != null && ce != null && cs in 0..ce && ce <= _state.code.length) {
            s = cs
            e = ce
        } else {
            s = _state.selectionStart
            e = _state.selectionEnd
        }
        val nextCode = _state.code.substring(0, s) + text + _state.code.substring(e)
        val nextCursor = s + text.length
        _state = _state.copy(
            code = nextCode,
            selectionStart = nextCursor,
            selectionEnd = nextCursor,
            composingStart = s,
            composingEnd = nextCursor,
            bufferVersion = _state.bufferVersion + 1L,
        )
    }

    /** Commits final IME text into the composing range and clears composing flags. */
    fun commitText(text: String) {
        val cs = _state.composingStart
        val ce = _state.composingEnd
        val s: Int
        val e: Int
        if (cs != null && ce != null && cs in 0..ce && ce <= _state.code.length) {
            s = cs
            e = ce
        } else {
            s = _state.selectionStart
            e = _state.selectionEnd
        }
        val nextCode = _state.code.substring(0, s) + text + _state.code.substring(e)
        val nextCursor = s + text.length
        _state = _state.copy(
            code = nextCode,
            selectionStart = nextCursor,
            selectionEnd = nextCursor,
            composingStart = null,
            composingEnd = null,
            bufferVersion = _state.bufferVersion + 1L,
        )
    }

    /** Paste replacing current selection (normalizes CRLF and lone CR to LF). */
    fun paste(multilineText: String) {
        val normalized = multilineText.replace("\r\n", "\n").replace('\r', '\n')
        val s = _state.selectionStart
        val e = _state.selectionEnd
        val nextCode = _state.code.substring(0, s) + normalized + _state.code.substring(e)
        val nextCursor = s + normalized.length
        _state = _state.copy(
            code = nextCode,
            selectionStart = nextCursor,
            selectionEnd = nextCursor,
            composingStart = null,
            composingEnd = null,
            bufferVersion = _state.bufferVersion + 1L,
        )
    }

    /** User edit helper for non-composing insert at selection (e.g. hardware keyboard or append). */
    fun insertTextAtSelection(text: String) {
        val s = _state.selectionStart
        val e = _state.selectionEnd
        val nextCode = _state.code.substring(0, s) + text + _state.code.substring(e)
        val nextCursor = s + text.length
        _state = _state.copy(
            code = nextCode,
            selectionStart = nextCursor,
            selectionEnd = nextCursor,
            composingStart = null,
            composingEnd = null,
            bufferVersion = _state.bufferVersion + 1L,
        )
    }

    /** Simulated Telex/VNI syllable typing through repeated setComposingText + commitText. */
    fun typeVietnameseSyllable(keys: String, keyboardType: KeyboardType, commit: Boolean = true): String {
        var syllable = ""
        val steps = mutableListOf<String>()
        for (ch in keys) {
            syllable = when (keyboardType) {
                KeyboardType.IME_TELEX -> applyTelexKey(syllable, ch)
                KeyboardType.IME_VNI -> applyVniKey(syllable, ch)
                KeyboardType.HARDWARE -> syllable + ch
            }
            steps.add(syllable)
            setComposingText(syllable)
        }
        if (commit && steps.isNotEmpty()) {
            commitText(steps.last())
        }
        return steps.lastOrNull().orEmpty()
    }

    /** Default Enter (soft or hardware keyboard): commits composing if any, inserts newline, never Run/Submit. */
    fun onEnter(isHardwareKeyboard: Boolean = false): EnterOutcome {
        val hadComposing = _state.hasComposingRegion
        if (hadComposing) {
            val cs = _state.composingStart ?: 0
            val ce = _state.composingEnd ?: cs
            val text = _state.code.substring(cs, ce)
            commitText(text)
        }
        insertTextAtSelection("\n")
        lastRunTriggeredSubmit = false
        return EnterOutcome(
            insertedNewline = true,
            committedComposing = hadComposing,
            triggeredRun = false,
            triggeredSubmit = false,
        )
    }

    fun actionRunTrial(): EditorActionRequest {
        lastRunTriggeredSubmit = false
        val request = EditorActionRequest(
            requestId = nextRequestId("run"),
            purpose = EditorActionPurpose.RUN,
            snapshot = captureSnapshot(),
        )
        runRequests.add(request)
        return request
    }

    fun actionSubmit(): EditorActionRequest {
        val request = EditorActionRequest(
            requestId = nextRequestId("submit"),
            purpose = EditorActionPurpose.SUBMIT,
            snapshot = captureSnapshot(),
        )
        _submitRecords.add(SubmitRecord(requestId = request.requestId, snapshot = request.snapshot))
        return request
    }

    /** Late or repeated result delivery: bound to snapshot, deduplicated by requestId. */
    fun onResultReturned(request: EditorActionRequest, payload: EditorResultPayload) {
        val stale = request.snapshot.versionSeq != _state.bufferVersion ||
            request.snapshot.digest != sha256Hex(_state.code)
        val label = if (stale) {
            "Kết quả bản trước · ${payload.verdict} · v${request.snapshot.versionSeq}"
        } else {
            "Kết quả bản hiện tại · ${payload.verdict} · v${request.snapshot.versionSeq}"
        }
        badgesByRequestId[request.requestId] = ResultBadge(
            badgeId = "badge-${request.requestId}",
            requestId = request.requestId,
            label = label,
            isStale = stale,
            basedOnVersion = request.snapshot.versionSeq,
            digest = request.snapshot.digest,
            codeSnapshot = request.snapshot.codeSnapshot,
            verdict = payload.verdict,
            purpose = request.purpose,
            errorLine = payload.errorLine,
            errorColumn = payload.errorColumn,
        )
    }

    /**
     * Scroll to an error line while keeping primary action visible when IME is open.
     * When [verifyVersion] is true and badge version/digest do not match current buffer, cursor is
     * not moved and draft code is left untouched.
     */
    fun jumpToErrorLine(
        line: Int,
        column: Int = 1,
        badge: ResultBadge? = null,
        verifyVersion: Boolean = false,
    ): JumpToErrorOutcome {
        require(line >= 1 && column >= 1)
        scrollTargetLine = line
        val layout = layoutState()
        val versionMatched = badge == null || badge.basedOnVersion == _state.bufferVersion
        val digestMatched = badge == null || badge.digest == sha256Hex(_state.code)
        val canMoveCursor = !(verifyVersion && badge != null && (!versionMatched || !digestMatched))
        val beforeCode = _state.code
        if (canMoveCursor) {
            val offset = offsetOfLineColumn(beforeCode, line, column)
            _state = _state.copy(
                selectionStart = offset,
                selectionEnd = offset,
                composingStart = null,
                composingEnd = null,
            )
        }
        lastRunTriggeredSubmit = false
        return JumpToErrorOutcome(
            scrollTargetLine = scrollTargetLine ?: line,
            primaryActionVisible = layout.primaryActionVisible,
            lastRunTriggeredSubmit = lastRunTriggeredSubmit,
            basedOnVersion = badge?.basedOnVersion,
            versionMatched = versionMatched,
            digestMatched = digestMatched,
            movedCursor = canMoveCursor,
            codePreserved = _state.code == beforeCode,
        )
    }

    fun rotate(newOrientation: EditorOrientation): TouchEditorModel {
        _state = _state.copy(orientation = newOrientation)
        return fromBundle(toBundle(), clock)
    }

    fun toBundle(): TouchEditorBundle = TouchEditorBundle(
        code = _state.code,
        selectionStart = _state.selectionStart,
        selectionEnd = _state.selectionEnd,
        composingStart = _state.composingStart,
        composingEnd = _state.composingEnd,
        bufferVersion = _state.bufferVersion,
        imeVisible = _state.imeVisible,
        fontScale = _state.fontScale,
        orientation = _state.orientation,
        badges = allBadges,
        submitRecords = submitRecords,
        imeInsetBottomPx = imeInsetBottomPx,
    )

    private fun captureSnapshot(): CodeSnapshot = CodeSnapshot(
        codeSnapshot = _state.code,
        versionSeq = _state.bufferVersion,
        digest = sha256Hex(_state.code),
        capturedMonotonicMs = clock.elapsedMonotonicMs(),
    )

    private fun nextRequestId(prefix: String): String {
        requestCounter += 1L
        return "$prefix-$requestCounter"
    }

    companion object {
        fun fromBundle(bundle: TouchEditorBundle, clock: LearningClock): TouchEditorModel = TouchEditorModel(
            clock = clock,
            initialState = TouchEditorState(
                code = bundle.code,
                selectionStart = bundle.selectionStart,
                selectionEnd = bundle.selectionEnd,
                composingStart = bundle.composingStart,
                composingEnd = bundle.composingEnd,
                bufferVersion = bundle.bufferVersion,
                imeVisible = bundle.imeVisible,
                fontScale = bundle.fontScale,
                orientation = bundle.orientation,
            ),
            initialImeInsetBottomPx = bundle.imeInsetBottomPx,
            restoredBadges = bundle.badges,
            restoredSubmits = bundle.submitRecords,
            restoredRequestCounter = bundle.badges.size.toLong() + bundle.submitRecords.size.toLong(),
        )

        fun sha256Hex(text: String): String {
            val digest = MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8))
            return digest.joinToString("") { "%02x".format(it) }
        }

        fun offsetOfLineColumn(code: String, line: Int, column: Int): Int {
            var currentLine = 1
            var idx = 0
            while (currentLine < line && idx < code.length) {
                if (code[idx] == '\n') currentLine += 1
                idx += 1
            }
            val lineEnd = code.indexOf('\n', idx).let { if (it < 0) code.length else it }
            return (idx + (column - 1)).coerceIn(idx, lineEnd)
        }

        private val TELEX_TONE_INDEX: Map<Char, Int> = mapOf(
            's' to 0, 'f' to 1, 'r' to 2, 'x' to 3, 'j' to 4,
        )

        private val VNI_TONE_INDEX: Map<Char, Int> = mapOf(
            '1' to 0, '2' to 1, '3' to 2, '4' to 3, '5' to 4,
        )

        private val TONED_VOWELS: Map<Char, List<Char>> = mapOf(
            'a' to listOf('á', 'à', 'ả', 'ã', 'ạ'),
            'ă' to listOf('ắ', 'ằ', 'ẳ', 'ẵ', 'ặ'),
            'â' to listOf('ấ', 'ầ', 'ẩ', 'ẫ', 'ậ'),
            'e' to listOf('é', 'è', 'ẻ', 'ẽ', 'ẹ'),
            'ê' to listOf('ế', 'ề', 'ể', 'ễ', 'ệ'),
            'i' to listOf('í', 'ì', 'ỉ', 'ĩ', 'ị'),
            'o' to listOf('ó', 'ò', 'ỏ', 'õ', 'ọ'),
            'ô' to listOf('ố', 'ồ', 'ổ', 'ỗ', 'ộ'),
            'ơ' to listOf('ớ', 'ờ', 'ở', 'ỡ', 'ợ'),
            'u' to listOf('ú', 'ù', 'ủ', 'ũ', 'ụ'),
            'ư' to listOf('ứ', 'ừ', 'ử', 'ữ', 'ự'),
            'y' to listOf('ý', 'ỳ', 'ỷ', 'ỹ', 'ỵ'),
        )

        private val REVERSE_TONED: Map<Char, Pair<Char, Int>> by lazy {
            val out = mutableMapOf<Char, Pair<Char, Int>>()
            for ((base, tones) in TONED_VOWELS) {
                tones.forEachIndexed { idx, ch -> out[ch] = base to idx }
            }
            out
        }

        private val SHAPE_BASES = setOf('a', 'ă', 'â', 'e', 'ê', 'i', 'o', 'ô', 'ơ', 'u', 'ư', 'y')

        private fun baseShapeOf(ch: Char): Char? {
            val lower = ch.lowercaseChar()
            if (lower in SHAPE_BASES) return lower
            return REVERSE_TONED[lower]?.first
        }

        private fun toneIndexOf(ch: Char): Int? = REVERSE_TONED[ch.lowercaseChar()]?.second

        private fun withShapeAndTone(shape: Char, toneIdx: Int?): Char = when (toneIdx) {
            null -> shape
            else -> TONED_VOWELS[shape]?.get(toneIdx) ?: shape
        }

        private fun targetVowelIndex(syllable: String): Int {
            var fallback = -1
            var bestShape = -1
            val priorityShapes = setOf('ê', 'ô', 'ơ', 'ă', 'ư', 'â')
            for (i in syllable.indices) {
                val shape = baseShapeOf(syllable[i]) ?: continue
                if (shape in priorityShapes) bestShape = i
                if (shape in setOf('a', 'e', 'o', 'ă', 'â', 'ô', 'ơ')) fallback = i else if (fallback < 0) fallback = i
            }
            return if (bestShape >= 0) bestShape else fallback
        }

        private fun applyToneAt(syllable: String, toneIdx: Int?): String {
            val idx = targetVowelIndex(syllable)
            if (idx < 0) return syllable
            val shape = baseShapeOf(syllable[idx]) ?: return syllable
            val replacement = withShapeAndTone(shape, toneIdx).toString()
            return syllable.substring(0, idx) + replacement + syllable.substring(idx + 1)
        }

        private fun applyVowelModifier(syllable: String, modifier: (Char) -> Char?): String {
            val idx = syllable.indexOfLast { baseShapeOf(it) != null }
            if (idx < 0) return syllable
            val shape = baseShapeOf(syllable[idx]) ?: return syllable
            val newShape = modifier(shape) ?: return syllable
            val tone = toneIndexOf(syllable[idx])
            val replacement = withShapeAndTone(newShape, tone).toString()
            return syllable.substring(0, idx) + replacement + syllable.substring(idx + 1)
        }

        internal fun applyTelexKey(syllable: String, key: Char): String {
            val k = key.lowercaseChar()
            val toneIdx = TELEX_TONE_INDEX[k]
            if (toneIdx != null) return applyToneAt(syllable, toneIdx)
            if (k == 'z') return applyToneAt(syllable, null)
            return when (k) {
                'w' -> {
                    if (syllable.isEmpty()) {
                        "ư"
                    } else {
                        val lastShape = baseShapeOf(syllable.last())
                        if (lastShape == 'a' || lastShape == 'o' || lastShape == 'u') {
                            applyVowelModifier(syllable) { shape ->
                                when (shape) {
                                    'a' -> 'ă'
                                    'o' -> 'ơ'
                                    'u' -> 'ư'
                                    else -> null
                                }
                            }
                        } else {
                            syllable + "ư"
                        }
                    }
                }
                'e' -> {
                    val lastShape = syllable.lastOrNull()?.let { baseShapeOf(it) }
                    if (lastShape == 'e') applyVowelModifier(syllable) { if (it == 'e') 'ê' else null } else syllable + k
                }
                'o' -> {
                    val lastShape = syllable.lastOrNull()?.let { baseShapeOf(it) }
                    if (lastShape == 'o') applyVowelModifier(syllable) { if (it == 'o') 'ô' else null } else syllable + k
                }
                'a' -> {
                    val lastShape = syllable.lastOrNull()?.let { baseShapeOf(it) }
                    if (lastShape == 'a') applyVowelModifier(syllable) { if (it == 'a') 'â' else null } else syllable + k
                }
                'd' -> {
                    if (syllable == "d") "đ" else syllable + k
                }
                else -> syllable + key
            }
        }

        internal fun applyVniKey(syllable: String, key: Char): String {
            VNI_TONE_INDEX[key]?.let { return applyToneAt(syllable, it) }
            return when (key) {
                '0' -> applyToneAt(syllable, null)
                '6' -> applyVowelModifier(syllable) { shape ->
                    when (shape) {
                        'e' -> 'ê'
                        'o' -> 'ô'
                        'a' -> 'â'
                        else -> null
                    }
                }
                '7' -> applyVowelModifier(syllable) { shape ->
                    when (shape) {
                        'o' -> 'ơ'
                        'u' -> 'ư'
                        else -> null
                    }
                }
                '8' -> applyVowelModifier(syllable) { shape -> if (shape == 'a') 'ă' else null }
                '9' -> if (syllable == "d") "đ" else syllable
                else -> syllable + key
            }
        }
    }
}
