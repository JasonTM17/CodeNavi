package dev.codenavi.app.core.navigation

import dev.codenavi.app.BuildConfig

/**
 * Verified App Link hosts for the deployment this APK was built for.
 *
 * The host is generated from the Gradle `codenaviApiBaseUrl` property (`manifestPlaceholders`
 * and `BuildConfig.APP_LINK_HOST`) instead of a placeholder deployment domain, so a build can
 * only claim links for the origin it actually talks to.
 */
object AppLinkConfig {
    val allowedHosts: Set<String> = setOfNotNull(BuildConfig.APP_LINK_HOST.trim().takeIf { it.isNotEmpty() })
}
