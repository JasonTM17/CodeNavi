package dev.codenavi.app.core.preferences

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.emptyPreferences
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import java.io.IOException
import java.util.Locale
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.map

enum class ThemeMode(val wire: String) {
    SYSTEM("system"),
    LIGHT("light"),
    DARK("dark");

    companion object {
        fun fromWireOrDefault(raw: String?): ThemeMode =
            entries.firstOrNull { it.wire == raw } ?: SYSTEM
    }
}

enum class AppLanguage(val wire: String, val languageTag: String?) {
    SYSTEM("system", null),
    VI("vi", "vi-VN"),
    EN("en", "en-US");

    companion object {
        fun fromWireOrDefault(raw: String?): AppLanguage =
            entries.firstOrNull { it.wire == raw } ?: SYSTEM
    }
}

/**
 * Local UI preferences stored in Preferences DataStore.
 * Strictly NO authentication tokens, secrets, PII, or Web-only skin axis (`androidSkinAxis = "none-v1"`).
 */
data class UserPreferences(
    val themeMode: ThemeMode = ThemeMode.SYSTEM,
    val language: AppLanguage = AppLanguage.SYSTEM,
    val compactCatalogLayout: Boolean = false,
)

fun resolveEffectiveDarkTheme(mode: ThemeMode, systemInDarkTheme: Boolean): Boolean = when (mode) {
    ThemeMode.SYSTEM -> systemInDarkTheme
    ThemeMode.LIGHT -> false
    ThemeMode.DARK -> true
}

/** Matches locked locale fallback (`vi` default when tag is neither `vi` nor `en`). */
fun resolveEffectiveLanguageTag(language: AppLanguage, systemTag: String): String = when (language) {
    AppLanguage.VI -> "vi"
    AppLanguage.EN -> "en"
    AppLanguage.SYSTEM -> {
        val normalized = systemTag.trim().lowercase(Locale.ROOT)
        if (normalized == "en" || normalized.startsWith("en-") || normalized.startsWith("en_")) "en" else "vi"
    }
}

object UserPreferencesKeys {
    val THEME_MODE = stringPreferencesKey("theme_mode")
    val APP_LANGUAGE = stringPreferencesKey("app_language")
    val COMPACT_CATALOG_LAYOUT = booleanPreferencesKey("compact_catalog_layout")
}

val Context.userPreferencesDataStore: DataStore<Preferences> by preferencesDataStore(
    name = "codenavi_user_prefs",
)

class UserPreferencesRepository(
    private val dataStore: DataStore<Preferences>,
) {
    val preferences: Flow<UserPreferences> = dataStore.data
        .catch { err ->
            if (err is IOException) emit(emptyPreferences()) else throw err
        }
        .map { prefs ->
            UserPreferences(
                themeMode = ThemeMode.fromWireOrDefault(prefs[UserPreferencesKeys.THEME_MODE]),
                language = AppLanguage.fromWireOrDefault(prefs[UserPreferencesKeys.APP_LANGUAGE]),
                compactCatalogLayout = prefs[UserPreferencesKeys.COMPACT_CATALOG_LAYOUT] ?: false,
            )
        }

    suspend fun setThemeMode(mode: ThemeMode) {
        dataStore.edit { prefs ->
            prefs[UserPreferencesKeys.THEME_MODE] = mode.wire
        }
    }

    suspend fun setLanguage(language: AppLanguage) {
        dataStore.edit { prefs ->
            prefs[UserPreferencesKeys.APP_LANGUAGE] = language.wire
        }
    }

    suspend fun setCompactCatalogLayout(compact: Boolean) {
        dataStore.edit { prefs ->
            prefs[UserPreferencesKeys.COMPACT_CATALOG_LAYOUT] = compact
        }
    }

    suspend fun resetToDefaults() {
        dataStore.edit { prefs ->
            prefs.clear()
        }
    }
}
