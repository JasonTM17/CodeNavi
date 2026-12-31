package vn.codenavi.identity.controller

import com.fasterxml.jackson.databind.ObjectMapper
import org.assertj.core.api.Assertions.assertThat
import org.assertj.core.api.Assertions.assertThatThrownBy
import org.junit.jupiter.api.Test
import org.springframework.mock.web.MockHttpServletRequest
import vn.codenavi.platform.domain.NotFoundError

class AllowedHostsAuthDomainResolverTest {
    private val resolver = AllowedHostsAuthDomainResolver(
        AllowedHostsAuthDomainResolver.parse("app.example.test=tenant-a,other.example.test=tenant-b", ObjectMapper()),
    )

    @Test
    fun `maps configured host to tenant and ignores x-forwarded-host`() {
        val request = MockHttpServletRequest().apply {
            addHeader("Host", "app.example.test:8443")
            addHeader("X-Forwarded-Host", "attacker.example.test")
            serverName = "attacker.example.test"
        }
        assertThat(resolver.resolveDomainId(request)).isEqualTo("tenant-a")
    }

    @Test
    fun `unknown host fails closed`() {
        val request = MockHttpServletRequest().apply {
            addHeader("Host", "evil.example.test")
            serverName = "evil.example.test"
        }
        assertThatThrownBy { resolver.resolveDomainId(request) }
            .isInstanceOf(NotFoundError::class.java)
            .extracting("code").isEqualTo("DOMAIN_NOT_FOUND")
    }
}
