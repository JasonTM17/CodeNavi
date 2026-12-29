package dev.codenavi.app.testing

import android.app.Application
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import dev.codenavi.app.R
import java.io.File
import java.util.Locale
import javax.xml.parsers.DocumentBuilderFactory
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.w3c.dom.Element

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class AndroidStringsLocaleParityTest {
    private fun parseStrings(file: File): LinkedHashMap<String, String> {
        assertTrue("Missing strings XML: ${file.absolutePath}", file.isFile)
        val dbf = DocumentBuilderFactory.newInstance()
        dbf.isNamespaceAware = false
        val doc = dbf.newDocumentBuilder().parse(file)
        val nodes = doc.getElementsByTagName("string")
        val out = LinkedHashMap<String, String>()
        for (i in 0 until nodes.length) {
            val el = nodes.item(i) as Element
            val name = el.getAttribute("name")
            assertTrue("Blank string key in ${file.name}", name.isNotBlank())
            assertEquals("Duplicate string key $name in ${file.name}", false, out.containsKey(name))
            val text = el.textContent
            assertTrue("Blank string value for $name in ${file.name}", text.isNotBlank())
            out[name] = text
        }
        return out
    }

    private fun placeholders(value: String): List<String> =
        Regex("%(?:\\d+\\$)?[a-zA-Z%]").findAll(value).map { it.value }.toList()

    @Test
    fun valuesAndValuesEnHaveExactKeyParityAndMatchingFormatPlaceholders() {
        val valuesXml = File(TestPaths.moduleDir, "src/main/res/values/strings.xml")
        val valuesEnXml = File(TestPaths.moduleDir, "src/main/res/values-en/strings.xml")
        val vi = parseStrings(valuesXml)
        val en = parseStrings(valuesEnXml)

        assertEquals(46, vi.size)
        assertEquals("values-en must have the exact key set of default values (no missing/extra keys)", vi.keys, en.keys)
        for ((key, viVal) in vi) {
            assertEquals("Format placeholders must match for $key", placeholders(viVal), placeholders(en[key].orEmpty()))
        }
        assertTrue(en["catalog_title"].orEmpty().any { it in 'a'..'z' })
    }

    @Test
    fun androidRuntimeResolvesEnglishAndVietnameseBundlesPerLocaleConfiguration() {
        val vi = parseStrings(File(TestPaths.moduleDir, "src/main/res/values/strings.xml"))
        val en = parseStrings(File(TestPaths.moduleDir, "src/main/res/values-en/strings.xml"))
        val base: Context = ApplicationProvider.getApplicationContext<Application>()

        fun contextFor(locale: Locale): Context {
            val cfg = android.content.res.Configuration(base.resources.configuration)
            cfg.setLocale(locale)
            return base.createConfigurationContext(cfg)
        }

        val viCtx = contextFor(Locale.forLanguageTag("vi-VN"))
        val enCtx = contextFor(Locale.forLanguageTag("en-US"))

        for (key in vi.keys) {
            val resId = base.resources.getIdentifier(key, "string", base.packageName)
            assertTrue("Resource R.string.$key must exist at runtime", resId != 0)
            assertEquals("Vietnamese locale string mismatch for $key", vi[key], viCtx.getString(resId))
            assertEquals("English locale string mismatch for $key", en[key], enCtx.getString(resId))
        }
        assertEquals(R.string.app_name, base.resources.getIdentifier("app_name", "string", base.packageName))
    }
}
