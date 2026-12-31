package vn.codenavi.contracts

import com.fasterxml.jackson.databind.ObjectMapper
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.mockito.Mockito.mock
import org.springframework.beans.factory.ObjectProvider
import org.springframework.context.support.GenericApplicationContext
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.mock.env.MockEnvironment
import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping
import vn.codenavi.app.http.ContestSubmissionController
import vn.codenavi.app.system.OpenApiAndMetricsController
import vn.codenavi.app.system.SystemController
import vn.codenavi.app.web.WebStaticController
import vn.codenavi.app.worker.InternalCertificationController
import vn.codenavi.app.worker.InternalJudgingWorkerController
import vn.codenavi.app.worker.LocalJudgeWorkflow
import vn.codenavi.audit.controller.AuditController
import vn.codenavi.audit.service.AuditService
import vn.codenavi.authoring.controller.AuthoringController
import vn.codenavi.authoring.service.AuthoringService
import vn.codenavi.catalog.controller.CatalogController
import vn.codenavi.catalog.service.CatalogService
import vn.codenavi.contest.api.ContestApi
import vn.codenavi.contest.controller.ContestController
import vn.codenavi.contest.service.ContestService
import vn.codenavi.game.controller.GameController
import vn.codenavi.game.service.GameService
import vn.codenavi.identity.api.IdentityApi
import vn.codenavi.identity.controller.AccountLifecycleController
import vn.codenavi.identity.controller.AdminUserController
import vn.codenavi.identity.controller.AuthController
import vn.codenavi.identity.controller.AuthDomainResolver
import vn.codenavi.identity.service.AdminUserService
import vn.codenavi.identity.service.AuthService
import vn.codenavi.judging.api.CertificationApi
import vn.codenavi.judging.api.JudgingApi
import vn.codenavi.judging.controller.JudgingController
import vn.codenavi.judging.service.JudgingService
import vn.codenavi.leaderboard.controller.LeaderboardController
import vn.codenavi.leaderboard.service.LeaderboardService
import vn.codenavi.learning.controller.LearningController
import vn.codenavi.learning.service.LearningService
import vn.codenavi.submission.controller.SubmissionController
import vn.codenavi.submission.service.SubmissionService
import vn.codenavi.support.controller.SupportController
import vn.codenavi.support.service.SupportService
import vn.codenavi.tutor.controller.TutorController
import vn.codenavi.tutor.service.TutorService
import java.time.Clock
import java.util.function.Supplier

/**
 * C21/RT-03: Spring-owned `openapi-v1.json` must match RequestMappingHandlerMapping 1:1.
 * The frozen legacy ADR 0020 contracts are untouched; this test only guards the Spring SSOT.
 */
class OpenApiRouteCatalogContractTest {

    @Test
    fun `openapi-v1 json matches RequestMappingHandlerMapping with zero phantom and zero undocumented routes`() {
        val clock = Clock.systemUTC()
        val mapper = ObjectMapper()
        val jdbc = mock(JdbcClient::class.java)
        val identityApi = mock(IdentityApi::class.java)
        val authService = AuthService(identityApi, clock, "contract-test-session-secret-0123456789")
        val domainResolver = AuthDomainResolver { "default" }
        val localJudgeProvider = mock(ObjectProvider::class.java) as ObjectProvider<LocalJudgeWorkflow>
        val controllers: List<Any> = listOf(
            AuditController(mock(AuditService::class.java)),
            AuthoringController(mock(AuthoringService::class.java)),
            CatalogController(mock(CatalogService::class.java), clock, mapper),
            ContestController(mock(ContestService::class.java), mapper),
            GameController(mock(GameService::class.java)),
            AccountLifecycleController(identityApi, authService, domainResolver),
            AdminUserController(mock(AdminUserService::class.java), mapper),
            AuthController(identityApi, authService, domainResolver),
            JudgingController(mock(JudgingService::class.java)),
            LeaderboardController(mock(LeaderboardService::class.java)),
            LearningController(mock(LearningService::class.java), mapper),
            SubmissionController(mock(SubmissionService::class.java)),
            SupportController(mock(SupportService::class.java)),
            TutorController(mock(TutorService::class.java)),
            ContestSubmissionController(mock(ContestApi::class.java), mock(SubmissionService::class.java), clock),
            OpenApiAndMetricsController(jdbc, null, null, clock),
            SystemController(jdbc, null),
            WebStaticController(MockEnvironment(), ""),
            InternalCertificationController(mock(CertificationApi::class.java), clock, "worker", "attest"),
            InternalJudgingWorkerController(
                mock(JudgingApi::class.java),
                clock,
                localJudgeProvider,
                mapper,
                "worker",
            ),
        )

        val context = GenericApplicationContext()
        controllers.forEachIndexed { index, controller ->
            context.beanFactory.registerSingleton("contractController$index", controller)
        }
        context.registerBean(RequestMappingHandlerMapping::class.java, Supplier { RequestMappingHandlerMapping() })
        context.use {
            it.refresh()
            val mapping = it.getBean(RequestMappingHandlerMapping::class.java)
            val actual = mutableSetOf<String>()
            for ((info, _) in mapping.handlerMethods) {
                val patterns = info.patternValues
                val verbs = info.methodsCondition.methods
                for (pattern in patterns) {
                    for (verb in verbs) {
                        actual += "${verb.name} ${normalizePattern(pattern)}"
                    }
                }
            }

            val openApiFile = locateOpenApiSourceFile()
            val spec = mapper.readTree(openApiFile.toFile())
            val pathsNode = spec.get("paths")
            val httpMethods = setOf("get", "post", "put", "delete", "patch")
            val documented = mutableSetOf<String>()
            pathsNode.fields().forEach { entry ->
                val path = entry.key
                val item = entry.value
                item.fieldNames().forEach { method ->
                    if (method in httpMethods) documented += "${method.uppercase()} $path"
                }
            }

            assertThat(spec.get("openapi").asText()).isEqualTo("3.1.0")
            assertThat(pathsNode.has("/codenavi/api/v1/auth/oidc/{provider}/start")).isFalse()
            assertThat(pathsNode.has("/codenavi/api/v1/auth/oidc/{provider}/callback")).isFalse()
            assertThat(pathsNode.has("/codenavi/api/v1/support/tickets")).isTrue()
            assertThat(spec.toString()).doesNotContain("GenericObject")

            val phantom = documented - actual
            val undocumented = actual - documented
            assertThat(phantom)
                .describedAs("OpenAPI routes with no Spring RequestMappingHandlerMapping handler")
                .isEmpty()
            assertThat(undocumented)
                .describedAs("Spring RequestMappingHandlerMapping handlers missing from openapi-v1.json")
                .isEmpty()
        }
    }

    private fun locateOpenApiSourceFile(): java.nio.file.Path {
        val relative = java.nio.file.Path.of("apps/server/app/src/main/resources/openapi/openapi-v1.json")
        val starts = listOfNotNull(
            System.getProperty("user.dir")?.let { java.nio.file.Path.of(it).toAbsolutePath().normalize() },
            java.nio.file.Path.of("").toAbsolutePath().normalize(),
        ).distinct()
        for (start in starts) {
            var current: java.nio.file.Path? = start
            while (current != null) {
                val candidate = current.resolve(relative)
                if (java.nio.file.Files.isRegularFile(candidate)) return candidate
                current = current.parent
            }
        }
        error("Cannot locate openapi-v1.json from $starts")
    }

    private fun normalizePattern(pattern: String): String {
        val sb = StringBuilder()
        var i = 0
        while (i < pattern.length) {
            val ch = pattern[i]
            if (ch == '{') {
                var depth = 1
                var j = i + 1
                while (j < pattern.length && depth > 0) {
                    when (pattern[j]) {
                        '{' -> depth += 1
                        '}' -> depth -= 1
                    }
                    j += 1
                }
                val inner = pattern.substring(i + 1, j - 1)
                sb.append('{').append(inner.substringBefore(':')).append('}')
                i = j
            } else {
                sb.append(ch)
                i += 1
            }
        }
        val normalized = sb.toString()
        return if (normalized.endsWith("/**")) normalized.removeSuffix("/**") + "/{path}" else normalized
    }
}
