package dev.codenavi.app.data.catalog

import android.app.Application
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import dev.codenavi.app.core.database.CodeNaviDatabase
import dev.codenavi.app.core.model.ProblemMode
import dev.codenavi.app.core.model.ProblemSummary
import dev.codenavi.app.core.network.OkHttpApiClient
import dev.codenavi.app.core.network.TokenBundle
import dev.codenavi.app.core.session.CacheCleaner
import dev.codenavi.app.core.session.InMemoryTokenStore
import dev.codenavi.app.core.session.SessionManager
import dev.codenavi.app.core.session.WorkCanceller
import dev.codenavi.app.core.testing.FakeApiClient
import dev.codenavi.app.core.testing.FakeHttpGate
import java.net.InetSocketAddress
import java.util.Collections
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class CatalogCursorPaginationTest {
    private lateinit var db: CodeNaviDatabase
    private lateinit var sessionManager: SessionManager
    private lateinit var repoScope: CoroutineScope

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
            onAccountDataCleared = { oldAccountId -> db.catalogDao().deleteByAccount(oldAccountId) },
        )
        repoScope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    }

    @After
    fun tearDown() {
        repoScope.cancel()
        db.close()
        Dispatchers.resetMain()
    }

    private fun springCard(docId: Int): String =
        """{"docId":$docId,"slug":"p-$docId","pillar":"algorithm","mode":"stdin_stdout",""" +
            """"difficulty":"easy","title":"Problem $docId","tags":[],"sortKey":$docId}"""

    private fun springPage(items: IntRange, nextSortKey: Int?, nextDocId: Int?): String =
        """{"items":[${items.joinToString(",") { springCard(it) }}],""" +
            """"nextSortKey":${nextSortKey ?: "null"},"nextDocId":${nextDocId ?: "null"}}"""

    private fun startServer(): HttpServer {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        assertTrue("ephemeral port must never be 8888", server.address.port != 8888)
        return server
    }

    private fun HttpExchange.sendJson(body: String) {
        responseHeaders.set("Content-Type", "application/json; charset=utf-8")
        val bytes = body.toByteArray(Charsets.UTF_8)
        sendResponseHeaders(200, bytes.size.toLong())
        responseBody.use { it.write(bytes) }
    }

    @Test
    fun okHttpClientFollowsCursorPagesPast100Items() = runBlocking {
        val queries = Collections.synchronizedList(mutableListOf<String>())
        val server = startServer()
        server.createContext("/codenavi/api/v1/catalog/problems") { exchange ->
            val query = exchange.requestURI.query.orEmpty()
            queries.add(query)
            if (query.contains("afterSortKey=100&afterDocId=100")) {
                exchange.sendJson(springPage(101..150, nextSortKey = null, nextDocId = null))
            } else {
                exchange.sendJson(springPage(1..100, nextSortKey = 100, nextDocId = 100))
            }
        }
        server.start()
        try {
            val client = OkHttpApiClient("http://127.0.0.1:${server.address.port}")
            val catalog = client.getCatalog("account-A", "default", accessToken = null)
            assertEquals(150, catalog.size)
            assertEquals((1..150).toList(), catalog.map { it.problemId })
            assertEquals(2, queries.size)
            assertTrue(queries[0].contains("page=1"))
            assertTrue(queries[0].contains("pageSize=100"))
            assertTrue(queries[0].contains("limit=100"))
            assertTrue(queries[1].contains("afterSortKey=100"))
            assertTrue(queries[1].contains("afterDocId=100"))
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun catalogRepositoryPersistsMoreThan100ItemsIntoRoom() = runBlocking {
        val api = FakeApiClient()
        val sessionManagerWithApi = SessionManager(
            apiClient = api,
            tokenStore = InMemoryTokenStore(),
            workCanceller = WorkCanceller { },
            cacheCleaner = CacheCleaner { },
        )
        val items = (1..150).map { id ->
            ProblemSummary(
                problemId = id,
                title = "Problem $id",
                mode = ProblemMode.StdinStdout,
                modeRaw = "stdin_stdout",
                enumDegraded = false,
                difficulty = "easy",
                difficultyRaw = "easy",
                revisionId = "rev-$id",
                bestStars = null,
                bookmarked = false,
            )
        }
        api.catalogByAccount["account-A"] = items
        val repo = CatalogRepository(db, api, sessionManagerWithApi, repoScope)
        sessionManagerWithApi.login("account-A", tokens = TokenBundle("tok-A", "rt-A"))
        withTimeout(10_000) {
            repo.state.first { it is CatalogState.Content && it.accountKey == "account-A" && it.items.size == 150 }
        }
        assertEquals(150, db.catalogDao().getCatalogOnce("account-A").size)
    }

    @Test
    fun refreshNowCancelsTrackedActiveFetchBeforeStartingNewFetch() = runBlocking {
        val api = FakeApiClient()
        val sessionManagerWithApi = SessionManager(
            apiClient = api,
            tokenStore = InMemoryTokenStore(),
            workCanceller = WorkCanceller { },
            cacheCleaner = CacheCleaner { },
        )
        val gate = FakeHttpGate<List<ProblemSummary>>()
        api.catalogGateAccountId = "account-A"
        api.catalogGate = gate
        api.catalogByAccount["account-A"] = listOf(
            ProblemSummary(
                problemId = 501,
                title = "Refreshed Problem",
                mode = ProblemMode.StdinStdout,
                modeRaw = "stdin_stdout",
                enumDegraded = false,
                difficulty = "easy",
                difficultyRaw = "easy",
                revisionId = "rev-501",
                bestStars = null,
                bookmarked = false,
            ),
        )
        val repo = CatalogRepository(db, api, sessionManagerWithApi, repoScope)
        sessionManagerWithApi.login("account-A", tokens = TokenBundle("tok-A", "rt-A"))
        withTimeout(10_000) { gate.entered.await() }

        repo.refreshNow()

        assertEquals("old in-flight fetch must be cancelled", 1, api.cancelledCallCount.get())
        val rows = withTimeout(10_000) {
            db.catalogDao().observeCatalog("account-A").first { list -> list.any { it.problemId == 501 } }
        }
        assertEquals(listOf(501), rows.map { it.problemId })
    }
}
