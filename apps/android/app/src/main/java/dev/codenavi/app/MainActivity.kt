package dev.codenavi.app

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.codenavi.app.core.designsystem.CodeNaviTheme
import dev.codenavi.app.core.navigation.CodeNaviAppScaffold
import dev.codenavi.app.core.preferences.UserPreferences
import dev.codenavi.app.core.preferences.resolveEffectiveDarkTheme
import kotlinx.coroutines.flow.MutableStateFlow

class MainActivity : ComponentActivity() {
    private lateinit var container: AppContainer
    private val incomingDeepLink = MutableStateFlow<String?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        container = (application as CodeNaviApplication).container
        if (savedInstanceState == null) {
            incomingDeepLink.value = intent?.dataString
        }
        setContent {
            val preferences by container.userPreferencesRepository.preferences
                .collectAsStateWithLifecycle(initialValue = UserPreferences())
            val pendingLink by incomingDeepLink.collectAsStateWithLifecycle()
            val darkTheme = resolveEffectiveDarkTheme(
                mode = preferences.themeMode,
                systemInDarkTheme = isSystemInDarkTheme(),
            )
            CodeNaviTheme(darkTheme = darkTheme) {
                CodeNaviAppScaffold(
                    container = container,
                    preferences = preferences,
                    pendingDeepLink = pendingLink,
                    onDeepLinkConsumed = { incomingDeepLink.value = null },
                )
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        intent.dataString?.let { incomingDeepLink.value = it }
    }
}
