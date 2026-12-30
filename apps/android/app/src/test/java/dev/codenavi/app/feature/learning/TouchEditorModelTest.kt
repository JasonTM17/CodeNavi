package dev.codenavi.app.feature.learning

import dev.codenavi.app.support.RepoFileLocator
import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Deterministic test clock: monotonic and wall clock advanced independently by tests. */
class MutableTestClock(
    var wallMs: Long = 1_700_000_000_000L,
    var monotonicMs: Long = 10_000L,
) : LearningClock {
    override fun wallClockMs(): Long = wallMs
    override fun elapsedMonotonicMs(): Long = monotonicMs
}

object LearningTestEvidence {
    private val json = Json { ignoreUnknownKeys = true }

    fun loadEvidenceSpec(): JsonObject {
        val file = RepoFileLocator.findRepoFile("infra/release/android-learning-78-81-evidence.json")
        assertNotNull("infra/release/android-learning-78-81-evidence.json must exist on clean HEAD tree", file)
        return json.parseToJsonElement(file!!.readText(Charsets.UTF_8)).jsonObject
    }

    fun writeMetrics(name: String, body: String) {
        val moduleDir = findAndroidAppModuleDir()
        val out = File(moduleDir, "build/tc78-81-metrics/$name.json")
        out.parentFile?.mkdirs()
        out.writeText(body, Charsets.UTF_8)
        assertTrue(out.isFile && out.readText(Charsets.UTF_8).isNotBlank())
    }

    private fun findAndroidAppModuleDir(): File {
        var dir: File? = File(System.getProperty("user.dir") ?: ".").absoluteFile
        repeat(12) {
            val d = dir ?: return@repeat
            val direct = File(d, "app/build.gradle.kts")
            if (direct.isFile && File(d, "gradlew.bat").isFile) return d
            val nested = File(d, "apps/android/app/build.gradle.kts")
            if (nested.isFile) return File(d, "apps/android")
            dir = d.parentFile
        }
        val cwd = File(System.getProperty("user.dir") ?: ".").absoluteFile
        return cwd
    }
}

class TouchEditorModelTest {
    private val evidenceSpec = LearningTestEvidence.loadEvidenceSpec()

    @Test
    fun telexAndVniComposingUpdatesReplaceRangeWithoutDuplicatingCharacters() {
        val expectedTelex = evidenceSpec.getValue("telexExpectations").jsonObject
        val telex1 = expectedTelex.getValue("tiees").toString().trim('"')
        val telex2 = expectedTelex.getValue("tieengs").toString().trim('"')

        val clock = MutableTestClock()
        val direct = TouchEditorModel(clock, initialCode = "fun x = 1\n// ")
        direct.setSelection(direct.state.code.length)
        direct.setComposingText("t")
        assertEquals("t", direct.state.composingRegionText())
        direct.setComposingText("ti")
        assertEquals("ti", direct.state.composingRegionText())
        assertEquals("fun x = 1\n// ti", direct.state.code)
        direct.setComposingText("tie")
        direct.setComposingText("tiế")
        assertEquals("fun x = 1\n// tiế", direct.state.code)
        // Repeated renders during composing must preserve composing range & text.
        val compS = direct.state.composingStart
        val compE = direct.state.composingEnd
        repeat(5) { direct.render() }
        assertEquals(compS, direct.state.composingStart)
        assertEquals(compE, direct.state.composingEnd)
        assertEquals("tiế", direct.state.composingRegionText())
        direct.commitText("tiế")
        assertNull(direct.state.composingStart)
        assertNull(direct.state.composingEnd)
        assertEquals("fun x = 1\n// tiế", direct.state.code)

        val telexModel = TouchEditorModel(clock, initialCode = "")
        assertEquals(telex1, telexModel.typeVietnameseSyllable("tiees", KeyboardType.IME_TELEX, commit = true))
        telexModel.insertTextAtSelection(" ")
        assertEquals(telex2, telexModel.typeVietnameseSyllable("tieengs", KeyboardType.IME_TELEX, commit = true))
        assertEquals("$telex1 $telex2", telexModel.state.code)
        assertFalse("No duplicated letters", telexModel.state.code.contains("tiếtiế") || telexModel.state.code.contains("tiee"))

        val vniModel = TouchEditorModel(clock, initialCode = "")
        val vni1 = vniModel.typeVietnameseSyllable("tie61", KeyboardType.IME_VNI, commit = true)
        vniModel.insertTextAtSelection(" ")
        val vni2 = vniModel.typeVietnameseSyllable("tie6ng1", KeyboardType.IME_VNI, commit = true)
        assertEquals("tiế", vni1)
        assertEquals("tiếng", vni2)
        assertEquals("tiế tiếng", vniModel.state.code)
    }

    @Test
    fun enterOnSoftOrHardwareKeyboardNeverTriggersRunOrSubmit() {
        val clock = MutableTestClock()
        val model = TouchEditorModel(clock, initialCode = "val a = 1")
        model.setSelection(model.state.code.length)
        model.setComposingText("tiê")
        val softEnter = model.onEnter(isHardwareKeyboard = false)
        assertTrue(softEnter.insertedNewline)
        assertTrue(softEnter.committedComposing)
        assertFalse(softEnter.triggeredSubmit)
        assertFalse(softEnter.triggeredRun)
        assertFalse(model.state.hasComposingRegion)

        model.setComposingText("abc")
        val hwEnter = model.onEnter(isHardwareKeyboard = true)
        assertTrue(hwEnter.insertedNewline)
        assertFalse(hwEnter.triggeredSubmit)
        assertEquals(0, model.submitRecords.size)
        assertEquals(0, model.runTrialRequests.size)
        assertFalse(model.lastRunTriggeredSubmit)
    }

    @Test
    fun runSnapshotBindsLateResultToOneStaleBadgeAndJumpGuardsNewDraft() {
        val clock = MutableTestClock(wallMs = 123_456_789L, monotonicMs = 777L)
        val v1Code = "fun tong(a: Int, b: Int) = a + b\n// line 2\n"
        val model = TouchEditorModel(clock, initialCode = v1Code, selectionStart = v1Code.length, imeVisible = true)
        val beforeRender = model.state
        repeat(3) { model.render() }
        assertEquals(beforeRender, model.state)

        val runReq = model.actionRunTrial()
        assertEquals(EditorActionPurpose.RUN, runReq.purpose)
        assertEquals(v1Code, runReq.snapshot.codeSnapshot)
        assertEquals(model.state.bufferVersion, runReq.snapshot.versionSeq)
        assertEquals(TouchEditorModel.sha256Hex(v1Code), runReq.snapshot.digest)
        assertEquals(777L, runReq.snapshot.capturedMonotonicMs)
        assertEquals("Run trial must not create submit records", 0, model.submitRecords.size)

        // User continues editing after pressing Run: bufferVersion increases.
        model.setSelection(model.state.code.length)
        model.insertTextAtSelection("val suaThem = 2\n")
        val editedCode = model.state.code
        val editedCursor = model.state.selectionStart
        assertTrue(model.state.bufferVersion > runReq.snapshot.versionSeq)

        val result = EditorResultPayload(requestId = runReq.requestId, verdict = "WA", errorLine = 2, errorColumn = 3)
        model.onResultReturned(runReq, result)
        model.onResultReturned(runReq, result) // duplicate callback delivery
        repeat(6) {
            val view = model.render()
            assertEquals("Re-render never multiplies stale badges", 1, view.staleBadges.size)
        }
        assertEquals(1, model.staleBadges.size)
        val badge = model.staleBadges.single()
        assertTrue(badge.isStale)
        assertEquals(runReq.snapshot.versionSeq, badge.basedOnVersion)
        assertEquals(v1Code, badge.codeSnapshot)
        assertTrue(badge.label.contains("bản trước"))
        assertEquals("Result arrival never overwrites newer code", editedCode, model.state.code)
        assertEquals("Result arrival never moves cursor by itself", editedCursor, model.state.selectionStart)

        // IME open: primary action stays visible and above IME inset; jump verifies version/digest.
        assertTrue(model.layoutState().imeVisible)
        assertTrue(model.layoutState().primaryActionVisible)
        assertFalse(model.layoutState().toolbarCoveredByIme)
        val guardedJump = model.jumpToErrorLine(line = 2, column = 3, badge = badge, verifyVersion = true)
        assertEquals(2, guardedJump.scrollTargetLine)
        assertEquals(2, model.layoutState().scrollTargetLine)
        assertTrue(guardedJump.primaryActionVisible)
        assertFalse(guardedJump.lastRunTriggeredSubmit)
        assertFalse(model.lastRunTriggeredSubmit)
        assertEquals(runReq.snapshot.versionSeq, guardedJump.basedOnVersion)
        assertFalse(guardedJump.versionMatched)
        assertFalse(guardedJump.digestMatched)
        assertFalse(guardedJump.movedCursor)
        assertTrue(guardedJump.codePreserved)
        assertEquals(editedCode, model.state.code)

        // Explicit Submit is separate and creates a submit record with its own snapshot.
        val submitReq = model.actionSubmit()
        assertEquals(EditorActionPurpose.SUBMIT, submitReq.purpose)
        assertEquals(1, model.submitRecords.size)
        assertEquals(editedCode, model.submitRecords.single().snapshot.codeSnapshot)
    }

    @Test
    fun rotationFontScalesKeyboardTypesMultilinePasteAndDraftReturnAllPreserveState() {
        val clock = MutableTestClock()
        val rows = mutableListOf<String>()
        val fontScales = listOf(1.0f, 1.3f, 2.0f)
        val orientations = listOf(EditorOrientation.PORTRAIT, EditorOrientation.LANDSCAPE)
        val keyboards = listOf(KeyboardType.IME_TELEX, KeyboardType.IME_VNI, KeyboardType.HARDWARE)

        for (keyboard in keyboards) {
            for (fontScale in fontScales) {
                for (orientation in orientations) {
                    val model = TouchEditorModel(
                        clock = clock,
                        initialCode = "class Demo {\n    ",
                        selectionStart = 18,
                        fontScale = fontScale,
                        orientation = orientation,
                        imeVisible = true,
                    )
                    // Leave an active composing region right before rotation.
                    if (keyboard == KeyboardType.IME_VNI) {
                        model.typeVietnameseSyllable("tie6", keyboard, commit = false)
                    } else {
                        model.typeVietnameseSyllable("tiee", KeyboardType.IME_TELEX, commit = false)
                    }
                    val pre = model.state
                    val rotated = model.rotate(if (orientation == EditorOrientation.PORTRAIT) EditorOrientation.LANDSCAPE else EditorOrientation.PORTRAIT)
                    assertEquals(pre.code, rotated.state.code)
                    assertEquals(pre.selectionStart, rotated.state.selectionStart)
                    assertEquals(pre.selectionEnd, rotated.state.selectionEnd)
                    assertEquals(pre.composingStart, rotated.state.composingStart)
                    assertEquals(pre.composingEnd, rotated.state.composingEnd)
                    assertEquals(pre.bufferVersion, rotated.state.bufferVersion)
                    assertEquals(fontScale, rotated.state.fontScale, 0.0001f)

                    // Return to draft after recreation from bundle again (second rotation).
                    val rotatedBack = TouchEditorModel.fromBundle(rotated.toBundle(), clock)
                    assertEquals(pre.code, rotatedBack.state.code)
                    assertEquals(pre.composingStart, rotatedBack.state.composingStart)
                    assertEquals(pre.composingEnd, rotatedBack.state.composingEnd)

                    // Multi-line paste replacing an explicit selection.
                    val pasteModel = TouchEditorModel(clock, initialCode = "abCDxy", selectionStart = 2, selectionEnd = 4, fontScale = fontScale, orientation = orientation)
                    pasteModel.paste("dòng một\r\ndòng hai\n")
                    assertEquals("abdòng một\ndòng hai\nxy", pasteModel.state.code)
                    assertFalse(pasteModel.state.composingStart != null)
                    assertEquals("ab".length + "dòng một\ndòng hai\n".length, pasteModel.state.selectionStart)

                    // Commit composing after rotation still works without duplicate characters.
                    rotatedBack.commitText(rotatedBack.state.composingRegionText())
                    assertFalse(rotatedBack.state.hasComposingRegion)
                    assertTrue(rotatedBack.state.code.startsWith("class Demo {\n    "))

                    rows.add(
                        "{\"keyboardType\":\"${keyboard.wire}\",\"fontScale\":$fontScale," +
                            "\"orientation\":\"${orientation.wire}\",\"codePreserved\":true," +
                            "\"selectionPreserved\":true,\"composingPreserved\":true," +
                            "\"pasteMultilineExact\":true}",
                    )
                }
            }
        }

        // Draft return case: leave to background and come back from persisted bundle.
        val draftModel = TouchEditorModel(clock, initialCode = "// nhap cu\nval x = 10\n")
        draftModel.setSelection(17)
        val savedBundle = draftModel.toBundle()
        val reopened = TouchEditorModel.fromBundle(savedBundle, clock)
        assertEquals(draftModel.state.code, reopened.state.code)
        assertEquals(17, reopened.state.selectionStart)

        LearningTestEvidence.writeMetrics(
            "tc78-editor-matrix",
            "{\"case\":\"tc78-keyboard-font-orientation\",\"staleBadgeCount\":1,\"submitOnRunCount\":0," +
                "\"casesCount\":${rows.size},\"draftReturnPreserved\":true,\"rows\":[${rows.joinToString(",")}]}",
        )
    }

    private fun TouchEditorState.composingRegionText(): String {
        val s = composingStart ?: return ""
        val e = composingEnd ?: return ""
        return code.substring(s, e)
    }
}
