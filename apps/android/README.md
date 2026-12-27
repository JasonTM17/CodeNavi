# CodeNavi Android (`apps/android`)

Standalone Jetpack Compose Android foundation for CodeNavi (Phase 11 + state/access/draft foundation of Phases 76–79).
Single Gradle subproject `:app`, namespace/applicationId `dev.codenavi.app`. It is intentionally decoupled from
apps/server and the root Node workspace: its Gradle wrapper, settings, and version catalog surface live entirely here.

## Toolchain and pinned versions

| Component | Version |
| --- | --- |
| JDK (build runtime) | 24.0.2 (source/target compatibility Java 17) |
| Gradle wrapper | 9.6.0 (`distributionSha256Sum` pinned in `gradle/wrapper/gradle-wrapper.properties`) |
| Android Gradle Plugin (AGP, built-in Kotlin) | 9.5.3 |
| Kotlin (Compose + Serialization compiler plugins; resolved stdlib) | 2.2.10 (resolved `kotlin-stdlib` 2.2.20) |
| KSP | 2.2.10-2.0.2 |
| Compile SDK / Build-Tools | 37 / 36.0.0 |
| Target SDK / Min SDK | 36 / 26 |
| Compose BOM (Material3, UI) | 2026.09.00 (resolved `compose-ui` 1.12.1) |
| Activity Compose / Core KTX | 1.12.4 / 1.17.0 |
| Lifecycle (ViewModel, SavedState, Runtime Compose) | declared 2.10.0 (resolved 2.11.x via Compose BOM alignment) |
| Navigation Compose | 2.10.2 |
| Room (runtime, ktx, compiler KSP, testing) | 2.8.5 |
| WorkManager KTX / DataStore Preferences | 2.12.0 / 1.3.0 |
| OkHttp / kotlinx-serialization-json / Coroutines | 4.12.0 / 1.8.1 / 1.10.2 |
| Test stack | JUnit 4.13.2, Robolectric 4.18.1 (SDK 34), `androidx.test:core` 1.6.1, coroutines-test 1.10.2 |

### `android.disallowKotlinSourceSets=false`

AGP 9.x enables built-in Kotlin and disallows legacy `kotlin.sourceSets` mutation by default. KSP `2.2.10-2.0.2` still
writes generated-source directories through `kotlin.sourceSets` in `build.gradle.kts`, so `gradle.properties` sets
`android.disallowKotlinSourceSets=false`. This is scoped to this module; `:app:kspDebugKotlin` and `:app:assembleDebug`
both pass.

## minSdk = 26 rationale (and classroom device survey status)

- Android 8.0 (API 26) is the baseline for modern Java crypto/TLS behavior needed by `KeystoreTokenStore`
  (`AndroidKeyStore` AES/GCM/NoPadding with StrongBox/Keystore-backed keys), `java.util.Base64` URL-safe without line
  breaks, `java.time`, and current OkHttp 4.12 / coroutines support without extra desugaring surface.
- API 26 covers modern student handsets while avoiding API 24–25 `KeyStore` AES key-derivation bugs that forced
  keystore workarounds on older OEM builds.
- Classroom device fleet survey (`khảo sát thiết bị lớp học`): **NOT_RUN** in this wave. Re-validate minSdk before
  Phase 14 lock if the survey finds classroom devices below API 26. `targetSdk = 36` matches Google Play target policy
  and current Phase 11 spec (Lint `OldTargetApi` warning for targetSdk 36 vs platform 37 is acknowledged).

## Package layering vs target multi-module map

This wave keeps one `:app` module with clean internal package boundaries mirroring the roadmap's Gradle module table.
Splitting these packages into physical Gradle subprojects is mechanical once feature surfaces stabilize:

| Target roadmap Gradle module | Current package under `dev.codenavi.app` | Status |
| --- | --- | --- |
| `app` | root (`MainActivity`, `CodeNaviApplication`, `AppContainer`) | Implemented (manual DI) |
| `core/navigation` | `MainActivity` + `feature/catalog/DeepLinkParser.kt`, `DeepLinkViewModel.kt` | Deep-link slice implemented; full NavHost graph partial |
| `core/model` | `core/model/Models.kt` (`ProblemMode`, `ProblemSummary`, `ProblemDetail`, `ErrorMapper`) | Implemented |
| `core/network` | `core/network/` (`ApiClient`, `OkHttpApiClient`, `WireCodec`, `pkce/Pkce.kt`) | Implemented (Phase 09/22 strict codec) |
| `core/database` | `core/database/` (`Entities`, `Daos`, `CodeNaviDatabase`, `Migrations`) | Implemented (v1→v2 expand-only migration) |
| `core/preferences` | DataStore dependency declared; settings screen slice not built | Dependency ready, feature **NOT_IMPLEMENTED** |
| `core/session` | `core/session/` (`TokenStore.kt`, `SessionManager.kt`) | Implemented (Keystore AES/GCM, SingleFlight refresh) |
| `core/designsystem` | `core/designsystem/` (`ThemeTokens.kt`, `CatalogLayoutPolicy.kt`) | Light/dark tokens + layout policy; Soft/Sketch Web-only per ADR 0017 |
| `core/testing` | `core/testing/FakeApiClient.kt` (main), `src/test/.../testing/` | Deterministic in-memory fake HTTP + gates (zero sockets) |
| `data/catalog` | `data/catalog/CatalogRepository.kt` | Implemented (Room-backed Flow, 8 states, stale-drop guard) |
| `data/learning`, `data/submission`, `data/game` | — | **NOT_IMPLEMENTED** (Phase 12/13 scope) |
| `feature/home` | `feature/home/HomeViewModel.kt` | Partial (ViewModel only) |
| `feature/catalog` | `feature/catalog/` (`CatalogViewModel`, `CatalogScreen`, `DeepLink*`) | Implemented (Compose screen + deep-link resolver) |
| `feature/workspace` | `feature/workspace/WorkspaceViewModel.kt` | Draft state/cursor persistence + effects (no full editor UI yet) |
| `feature/auth`, `feature/history`, `feature/games`, `feature/contest`, `feature/profile` | — | **NOT_IMPLEMENTED** (later phases) |

### Dependency injection choice: manual `AppContainer`, Hilt deferred

Hilt is **NOT_IMPLEMENTED / deferred**. `AppContainer` wires `CodeNaviDatabase`, `KeystoreTokenStore`,
`OkHttpApiClient`, `SessionManager`, `CatalogRepository`, and ViewModel factories manually. Unit and Robolectric tests
inject `FakeApiClient` + `InMemoryTokenStore` + recording `WorkCanceller`/`CacheCleaner` directly into constructors.
Rationale: keeps KSP + AGP built-in Kotlin surface minimal and makes session/gate tests pure JVM with no DI graph
boilerplate. Swapping Hilt later is isolated to `AppContainer` + `MainActivity` factory calls.

## Security, session, and storage invariants

- **PKCE (RFC 7636)**: `core/network/pkce/Pkce.kt` generates 32-byte verifier (43 chars, unreserved charset) and S256
  challenge; `PkceRfc7636Test` verifies the RFC 7636 Appendix B vector.
- **Token storage**: production `KeystoreTokenStore` encrypts tokens with AES/GCM/NoPadding using an `AndroidKeyStore`
  key (`setUserAuthenticationRequired(false)` so background refresh works). No `SharedPreferences` token storage.
  Tokens are never persisted in Room — `sqlite_master` test asserts zero columns named `token*` across all tables.
- **SingleFlight refresh**: `SessionManager.refreshSession` uses a `refreshMutex` plus double-checked
  generation/account/sessionId and last-rotated-token tracking. Two or five concurrent 401 callers for the same token
  trigger exactly **1** HTTP refresh. A refresh completing after an account switch throws `SessionStaleException` and
  never overwrites the new account's tokens.
- **Account-scoped Room + Flow**: every `catalog_cache` and `drafts` row carries `accountId` (guest rows use a distinct
  reserved guest key). `CatalogRepository` keys Flow collection and writes by the session generation captured at fetch
  start; `activeFetchJob` is cancelled on session change, old WorkManager work is cancelled by opaque `accountId` tag
  (never email), old account tokens/HTTP cache/DB cache are cleared, and a non-cancellable late response increments
  `staleDropEvents` without writing to Room or emitting old-account items.
- **Draft recovery (TC-76)**: `WorkspaceDraftStore` persists text + `cursorPosition` (+ `selectionEnd` from v2) to Room
  keyed by `(accountId, problemId, revisionId)`. `SavedStateHandle` only carries primitive IDs/cursor keys, never the
  draft body. Navigation events are one-shot `Channel` effects (never replayed from restored `UiState`).
- **Deep links (TC-77)**: `DeepLinkParser` only accepts `codenavi://problem/<positive-int>` or HTTPS App Links on
  `codenavi.example.edu.vn` with strict typed positive IDs and rejects path traversal, unknown hosts/schemes
  (`javascript:`), leading zeros, encoded separators, fragments, extra segments, and mismatched `domainId` query params.
  `DeepLinkViewModel` never puts title/body in `DeepLinkUiState` (fallback states carry only destination, safe error
  code, and message resource key), re-checks session generation after `getSession` and before navigating, and re-fetches
  permission from the server after login (`revalidatePendingAfterLoginNow`).
- **Destructive DB fallback**: never enabled (static source scan test enforces absence across `.kt`/`.kts`).
- **Wire compatibility**: `WireCodec` decodes via explicit `JsonObject` inspection to enforce Phase 22 `absent` vs
  explicit-null rules (`problemId` string rejected, `reviewNote: null` rejected, missing `bestStars`/`user` rejected,
  unknown `mode` → `ProblemMode.Unknown` with `modeRaw` + `enumDegraded = true`). Tests read the tracked contract
  fixtures `packages/contracts/fixtures/compat/tc22-cases.json` and `wire-codecs.json` read-only.
- **Accessibility & design tokens**: `ComposeTokenContrastTest` asserts Compose light/dark hex values equal web CSS
  tokens from Phase 05, checks WCAG AA contrast (all measured ratios ≥ 5.48:1; body text ≥ 15.27:1), 48 dp touch target,
  and adaptive two-pane width policy. Soft/Sketch skins remain Web-only per ADR 0017 conservative default.

## Building and running JVM tests

No `local.properties` or hardcoded SDK paths are checked in. Provide SDK and Gradle homes via environment variables
(`local.properties` is also `.gitignore`d if used locally). From this directory (`apps/android`):

```powershell
$env:JAVA_HOME = '<path-to-jdk-24>'
$env:ANDROID_HOME = '<path-to-android-sdk>'
# Optional isolated homes for CI/agent runs:
# $env:GRADLE_USER_HOME = '<temp-gradle-home>'
# $env:ANDROID_USER_HOME = '<temp-android-home>'

.\gradlew.bat :app:checkDebugAarMetadata :app:assembleDebug :app:testDebugUnitTest :app:lintDebug --no-daemon --console=plain
```

`MigrationTestHelper` reads exported Room schema JSON from `app/schemas/` (added to debug `assets` and packaged into
unit-test assets) and opens a real on-disk SQLite database via `FrameworkSQLiteOpenHelperFactory` under Robolectric SDK 34.

## Verified scope vs NOT_RUN

| Check | Status |
| --- | --- |
| `:app:checkDebugAarMetadata` | PASS |
| `:app:assembleDebug` (APK minSdk 26, targetSdk 36 via `aapt2 dump badging`) | PASS |
| `:app:testDebugUnitTest` (29 tests, 0 failures, 0 errors, 0 skipped — incl. TC-11, TC-76, TC-77, RFC 7636, TC22 wire, Room 1→2, contrast) | PASS (JVM/Robolectric only) |
| `:app:lintDebug` | PASS (0 errors, 12 warnings — dependency newer-version notices and `targetSdk 36` `OldTargetApi`) |
| `node --test tests/infra/folder-layout.test.mjs` | PASS (13/13) |
| `node infra/scripts/gates/boundaries.mjs` | PASS (exit 0) |
| `connectedDebugAndroidTest` / instrumented Compose UI tests on emulator (`emulator-5618` untouched, no `adb` used) | **NOT_RUN** (deferred to device-capable phase; all tests above run on JVM) |
| Compose native-graphics screenshot artifact (optional handoff evidence) | **NOT_RUN** (not captured to keep headless JVM suite deterministic) |
| Real OIDC login, Spring real session/bookmark validation (Phase 12), `assetlinks.json` publication on `codenavi.example.edu.vn` | **NOT_RUN** |
| TalkBack on physical device, real offline toggle, process death via OS (adb), classroom device survey | **NOT_RUN** (covered on JVM via state/store tests; hardware verification pending) |
| Hilt DI graph | **NOT_IMPLEMENTED** (manual `AppContainer`, see above) |
