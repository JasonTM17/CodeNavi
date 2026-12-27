package dev.codenavi.app.core.network

import dev.codenavi.app.core.model.ProblemSummary
import dev.codenavi.app.core.model.ProtocolLock
import dev.codenavi.app.core.model.SubmissionRecordDto
import dev.codenavi.app.testing.MobileV1Corpus
import dev.codenavi.app.testing.TestPaths
import java.io.File
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class VersionLockV1AlignmentTest {
    private val versionLock: JsonObject by lazy {
        val f = File(TestPaths.repoRoot, "packages/contracts/version-lock-v1.json")
        assertTrue("version-lock-v1.json must exist in repo", f.isFile)
        MobileV1Corpus.json.parseToJsonElement(f.readText(Charsets.UTF_8)) as JsonObject
    }

    @Test
    fun c17DeferAndClosedRuntimeSetMatchVersionLockAndJobSchema() {
        val decisions = versionLock["contractLockDecisions"] as JsonObject
        val c17 = decisions["c17Defer"] as JsonObject
        assertEquals(false, (c17["c17Enabled"] as JsonPrimitive).content.toBoolean())
        assertEquals(false, (c17["addedToRuntimeEnum"] as JsonPrimitive).content.toBoolean())
        val runtimes = (c17["runtimes"] as kotlinx.serialization.json.JsonArray).map { (it as JsonPrimitive).content }
        assertEquals(runtimes, ProtocolLock.RUNTIMES)
        assertEquals(runtimes.toSet(), WireCodec.knownRuntimeIds)
    }

    @Test
    fun softSketchWebOnlySkinAxisAndNoSkinFieldOnCoreDtos() {
        val decisions = versionLock["contractLockDecisions"] as JsonObject
        val skin = decisions["softSketchSkin"] as JsonObject
        assertEquals("none-v1", (skin["androidSkinAxis"] as JsonPrimitive).content)
        assertEquals(ProtocolLock.ANDROID_SKIN_AXIS, (skin["androidSkinAxis"] as JsonPrimitive).content)
        assertEquals(4, (skin["androidCombinationsCount"] as JsonPrimitive).content.toInt())
        assertEquals(ProtocolLock.ANDROID_THEME_COMBINATIONS, 4)
        assertEquals(false, (skin["coreDtoAddsSkinField"] as JsonPrimitive).content.toBoolean())
        for (cls in listOf(ProblemSummary::class.java, SubmissionRecordDto::class.java)) {
            assertTrue(cls.simpleName + " must not add a skin field", cls.declaredFields.none { it.name.equals("skin", ignoreCase = true) })
        }
    }

    @Test
    fun retentionDefaultZeroPkRulingAndSdkLevelsMatchVersionLock() {
        val decisions = versionLock["contractLockDecisions"] as JsonObject
        val retention = decisions["operationsRetention"] as JsonObject
        assertEquals(0, (retention["retentionDays"] as JsonPrimitive).content.toInt())
        assertEquals(0, (retention["defaultRetentionDays"] as JsonPrimitive).content.toInt())
        assertEquals(false, (retention["mongoTtlEnabled"] as JsonPrimitive).content.toBoolean())

        val pk = decisions["pkRuling"] as JsonObject
        assertEquals("UUID", (pk["aggregatePkSqlType"] as JsonPrimitive).content)
        assertEquals(false, (pk["objectId24HexAsTargetDbPk"] as JsonPrimitive).content.toBoolean())

        val sdk = decisions["sdkLevels"] as JsonObject
        assertEquals("26", (sdk["minSdk"] as JsonPrimitive).content)
        assertEquals("provisional-proposal", (sdk["minSdkStatus"] as JsonPrimitive).content)
        assertEquals("36", (sdk["targetSdk"] as JsonPrimitive).content)

        val android = versionLock["android"] as JsonObject
        assertEquals("37", ((android["compileSdk"] as JsonObject)["version"] as JsonPrimitive).content)
        assertEquals("36", ((android["targetSdk"] as JsonObject)["version"] as JsonPrimitive).content)
        assertEquals("26", ((android["minSdk"] as JsonObject)["version"] as JsonPrimitive).content)
    }
}
