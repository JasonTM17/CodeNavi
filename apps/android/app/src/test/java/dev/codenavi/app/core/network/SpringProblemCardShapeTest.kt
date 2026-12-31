package dev.codenavi.app.core.network

import dev.codenavi.app.core.model.ProblemMode
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A17 regression: Spring Jackson serializes `ProblemCard`/`PublicProblemDetail` with BOTH the
 * `docId` key and the derived `problemId` getter alias. `isSpringProblemShape()` must classify the
 * Spring shape by its Spring-only markers (docId/slug/pillar/activeRevisionId/sortKey) BEFORE it
 * looks at the alias, otherwise every live catalog response falls into the strict mobile-v1 decoder
 * and fails `MISSING_REQUIRED_FIELD: revisionId`.
 */
class SpringProblemCardShapeTest {
    private val activeRevision = "019b1000-0000-7000-8000-000000000001"

    private fun springCard(docId: Int, title: String) =
        """{"docId":$docId,"slug":"bai-$docId","pillar":"algorithm","mode":"stdin_stdout",""" +
            """"difficulty":"easy","title":"$title","tags":[],"sortKey":$docId,""" +
            """"progress":"unattempted","bookmarked":false,"runtimes":["python"],""" +
            """"world":null,"patternFamily":null,"problemId":$docId}"""

    private fun springCatalogPage(docIds: List<Int>) =
        """{"items":[${docIds.joinToString(",") { springCard(it, "Bài $it") }}],""" +
            """"nextSortKey":null,"nextDocId":null,"total":${docIds.size},"pageSize":${docIds.size}}"""

    @Test
    fun springCatalogPageWithProblemIdAliasDecodesAsSpringNotStrictMobileV1() {
        val (items, meta) = SpringCompatCodec.decodeDualCatalogPage(springCatalogPage(listOf(9002, 9004)))

        assertEquals(2, items.size)
        assertEquals(listOf(9002, 9004), items.map { it.problemId })
        assertEquals("Bài 9002", items[0].title)
        assertEquals(ProblemMode.StdinStdout, items[0].mode)
        assertEquals("easy", items[0].difficulty)
        // ProblemCard has no activeRevisionId, so the documented doc-scoped fallback revision applies.
        assertEquals("spring-doc-9002", items[0].revisionId)
        assertEquals(2, meta.first)
        assertEquals(1, meta.second)
        assertEquals(2, meta.third)
    }

    @Test
    fun springPublicProblemDetailWithProblemIdAndRevisionIdAliasesDecodesStatement() {
        val detail = SpringCompatCodec.decodeDualProblemDetail(springDetail(), domainId = "default")

        assertEquals(9002, detail.summary.problemId)
        assertEquals("Bài 9002", detail.summary.title)
        assertEquals(activeRevision, detail.summary.revisionId)
        assertEquals("Đề tiếng Việt", detail.statement)
        assertTrue(detail.published)
        assertEquals("default", detail.domainId)
    }

    @Test
    fun aliasedSpringShapeStaysSpringEvenWhenTheDerivedProblemIdMatchesDocId() {
        // Guard against a future "problemId is enough" shortcut: the Spring revision alias must win.
        val aliased =
            """{"docId":9007,"slug":"bai-9007","pillar":"algorithm","mode":"sql_query",""" +
                """"difficulty":"medium","title":"Bài 9007","tags":[],"sortKey":9007,""" +
                """"activeRevisionId":"$activeRevision","problemId":9007,"revisionId":"$activeRevision"}"""
        val (_, _) = SpringCompatCodec.decodeDualCatalogPage("""{"items":[$aliased]}""")
        val detail = SpringCompatCodec.decodeDualProblemDetail(aliased)
        assertEquals(9007, detail.summary.problemId)
        assertEquals(activeRevision, detail.summary.revisionId)
        assertEquals(ProblemMode.SqlQuery, detail.summary.mode)
    }

    private fun springDetail() =
        """{"docId":9002,"slug":"bai-9002","pillar":"algorithm","mode":"stdin_stdout",""" +
            """"difficulty":"easy","title":"Bài 9002","tags":[],"activeRevisionId":"$activeRevision",""" +
            """"runtimes":["python"],"statement":{"vi":"Đề tiếng Việt","en":"English statement"},""" +
            """"constraints":"","samples":[],"starterCode":{},"limits":null,"algorithm":null,""" +
            """"sqlSchema":null,"world":null,"patternFamily":null,"systemDesign":null,""" +
            """"designPattern":null,"provenance":null,"bookmarked":false,"progress":"unattempted",""" +
            """"bestStars":null,"problemId":9002,"revisionId":"$activeRevision"}"""
}
