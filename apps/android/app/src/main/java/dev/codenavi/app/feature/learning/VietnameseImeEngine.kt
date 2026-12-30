package dev.codenavi.app.feature.learning

/**
 * Vietnamese Telex/VNI syllable engine for the touch editor IME composing loop (TC-78).
 *
 * Pure deterministic functions: each physical keystroke maps to one composed syllable, so repeated
 * `setComposingText` calls replace the composing range instead of appending duplicate characters.
 */
internal object VietnameseImeEngine {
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
