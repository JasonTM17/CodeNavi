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
- Classroom device fleet survey (`khảo sát thiết bị lớp học`): **NOT_RUN** in this wave. Per
  `packages/contracts/version-lock-v1.json` (`contractLockDecisions.sdkLevels` and `android.minSdk`), `minSdk = "26"`
  is explicitly **`provisional-proposal`** (`minSdkSurveyStatus: "NOT_RUN"`, owner sign-off `pending`) — not a final
  floor. Alternatives `28`/`29` remain candidates until the classroom survey completes. `targetSdk = 36` is
  `locked-play-policy` (Google Play policy effective 2026-08-31) and `compileSdk = 37` (Lint `OldTargetApi` warning
  for targetSdk 36 vs platform 37 is non-fatal and acknowledged).

## Package layering vs target multi-module map

This wave keeps one `:app` module with clean internal package boundaries mirroring the roadmap's Gradle module table.
Splitting these packages into physical Gradle subprojects is mechanical once feature surfaces stabilize:

| Target roadmap Gradle module | Current package under `dev.codenavi.app` | Status |
| --- | --- | --- |
| `app` | root (`MainActivity`, `CodeNaviApplication`, `AppContainer`) | Implemented (manual DI) |
| `core/navigation` | `MainActivity` + `feature/catalog/DeepLinkParser.kt`, `DeepLinkViewModel.kt` | Deep-link slice implemented; full NavHost graph partial |
| `core/model` | `core/model/Models.kt`, `ContractDtos.kt` (`ProblemMode`, `ProblemSummary`, `Verdict`, `SessionPayload`, `SubmissionRecordDto`, `ProtocolLock`, `ErrorMapper`) | Implemented; aligned to Phase 09 lock |
| `core/network` | `core/network/` (`ApiClient`, `OkHttpApiClient`, `WireCodec`, `pkce/Pkce.kt`) | Codec layer aligned to `codenavi-v1`; Run/Submit/History HTTP methods on `ApiClient` still **NOT_IMPLEMENTED** (Phase 12) |
| `core/database` | `core/database/` (`Entities`, `Daos`, `CodeNaviDatabase`, `Migrations`) | Implemented (v1→v2 expand-only migration) |
| `core/preferences` | DataStore dependency declared; settings screen slice not built | Dependency ready, feature **NOT_IMPLEMENTED** |
| `core/session` | `core/session/` (`TokenStore.kt`, `SessionManager.kt`) | Implemented (Keystore AES/GCM, SingleFlight refresh) |
| `core/designsystem` | `core/designsystem/` (`ThemeTokens.kt`, `CatalogLayoutPolicy.kt`) | Light/dark tokens + layout policy; Soft/Sketch Web-only per ADR 0017 |
| `core/testing` | `core/testing/FakeApiClient.kt` (src/test), `src/test/.../testing/` | Deterministic in-memory fake HTTP + gates (zero sockets) |
| `data/catalog` | `data/catalog/CatalogRepository.kt` | Implemented (Room-backed Flow, 8 states, stale-drop guard) |
| `data/learning`, `data/submission`, `data/game` | — | **NOT_IMPLEMENTED** (Phase 12/13 scope) |
| `feature/home` | `feature/home/HomeViewModel.kt` | Partial (ViewModel only) |
| `feature/catalog` | `feature/catalog/` (`CatalogViewModel`, `CatalogScreen`, `DeepLink*`) | Implemented (Compose screen + deep-link resolver) |
| `feature/workspace` | `feature/workspace/WorkspaceViewModel.kt` | Draft state/cursor persistence + one-shot effects; `NavigateToHistory(problemId)` wired as event; Compose editor UI and NavHost route **NOT_IMPLEMENTED** |
| `feature/auth`, `feature/history`, `feature/games`, `feature/contest`, `feature/profile` | — | **NOT_IMPLEMENTED** (later phases; `HISTORY_ROUTE = "history"` reserved for NavHost) |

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
  permission from the server after login (`revalidatePendingAfterLoginNow`). Concurrent link resolution is
  latest-link-wins: `openDeepLink` cancels the tracked prior Job and bumps a monotonically increasing generation
  counter, and `resolveLinkNow` bumps generation so concurrent callers supersede earlier ones. Network I/O is not
  serialized behind a shared mutex (so a NonCancellable stuck link A cannot block B). Every suspend boundary and
  catch block checks coroutine cancellation plus link generation, so even if A swallows `CancellationException` and
  returns late data or a 401 error, A never writes UI state, `pendingProblemTarget`, or effects after B arrives.
- **Workspace submit navigation**: `WorkspaceViewModel.onSubmitSucceededNavigateToHistory()` emits one-shot
  `WorkspaceUiEffect.NavigateToHistory(problemId)` (never `NavigateToProblem(problemId + 1)`), never replayed after
  rotation or process death. `MainActivity` currently hosts `CatalogScreen` directly (no full `NavHost` graph yet);
  `WorkspaceViewModel.HISTORY_ROUTE` (`"history"`) is the route name reserved for the Phase 12 NavHost wiring.
- **Localization (`values-en`)**: default `src/main/res/values/strings.xml` holds the 9 Vietnamese strings; `values-en`
  (`src/main/res/values-en/strings.xml`) translates all 9 keys with identical format placeholders (`%1$s`, `%2$s`,
  `%3$s`). `AndroidStringsLocaleParityTest` checks exact key-set parity on disk and verifies Android runtime
  resource resolution under `vi-VN` and `en-US` configurations via Robolectric.
- **Destructive DB fallback**: never enabled (static source scan test enforces absence across `.kt`/`.kts`).
- **Wire compatibility (`codenavi-v1` lock + Phase 22)**: `WireCodec` uses explicit two-pass `JsonObject` validation
  (Pass 1 required-key presence in schema `required` order, Pass 2 value checks in sorted property-name order;
  non-object roots reject `INVALID_BODY_SHAPE` with null `field`). Explicit `null` vs `absent` is never truthiness-based.
- **Accessibility & design tokens**: `ComposeTokenContrastTest` asserts Compose light/dark hex values equal web CSS
  tokens from Phase 05, checks WCAG AA contrast (all measured ratios ≥ 5.48:1; body text ≥ 15.27:1), 48 dp touch target,
  and adaptive two-pane width policy. Soft/Sketch skins remain Web-only per ADR 0017 conservative default.

## Phase 09 contract lock alignment (`codenavi-v1` / `version-lock-v1`)

Aligned to `packages/contracts/openapi/codenavi-v1.yaml`, `packages/contracts/version-lock-v1.json` and
`packages/contracts/judging/job-v1.schema.json` from commit `0f598c8`. Unit tests read the tracked fixtures directly
(read-only, SHA-256 verified against `manifest.json` on LF-normalized bytes — never copied into `assets` to avoid hash
duplication). `MobileV1Corpus`/`TestPaths` walk up from `user.dir` and the module directory to find
`packages/contracts/fixtures/mobile-v1/manifest.json` and fail loudly if missing.

### Drift found in Android client and how it was fixed

| Area | Previous Android behavior | Locked rule & fix |
| --- | --- | --- |
| Verdict enum | `Verdict` mixed UI states (`Pending` from `PENDING/QUEUED/RUNNING`), non-standard `RTE` string, omitted `MLE`/`OLE`/`SE`/`RE` | Closed 8 values `AC, WA, CE, RE, TLE, MLE, OLE, SE` + `null` (`Verdict.WIRE_VALUES`); `IE`/`RTE` fail `UNKNOWN_ENUM_VALUE`. `decodeSubmissionAccepted` rejects `verdict: "AC"` on HTTP 202 (`ADMISSION_VERDICT_AC_FORBIDDEN`) — 202 is admission, never AC. |
| Session DTO | `SessionUser.id: String`; `decodeSession` required only `user` and treated `csrfToken` as optional | `SessionPayload` requires `domainId`, `csrfToken`, `user` (required-nullable), `permissions` (`author/publish/rejudge`); `user.id` is JSON integer `>= 1` (`name` minLength 1); `role`/`devLocal` optional non-nullable. `OkHttpApiClient.getSession` maps `user.id.toString()` to session `accountId` and uses wire `domainId`. |
| `ProblemSummary` validation order & `runtimeId` | Checked fields sequentially (a bad `title` type could mask a missing `mode`); mapped non-easy/medium/hard `difficulty` to `"unknown"`; ignored `runtimeId` | Two-pass lock order (Pass 1 required order `problemId, title, mode, difficulty, revisionId, bestStars, bookmarked`; Pass 2 sorted property order); `runtimeId` validated fail-closed (`UNKNOWN_ENUM_VALUE` at `runtimeId`, `x-validated-only` so omitted from output); `difficulty` keeps raw wire string per schema; `bestStars` min 0 and string minLength checks. |
| `ErrorEnvelope` | Threw legacy `INVALID_ERROR_ENVELOPE` on bad pattern, ignored `retryable`/`recovery` | Schema codes: missing `error`/`requestId`/`code` → `MISSING_REQUIRED_FIELD` (exact field), pattern/type violation → `INVALID_FIELD_TYPE` (`code` pattern `^[A-Z0-9_]{1,64}$`, `requestId` pattern `^[A-Za-z0-9._-]{8,64}$`). Optional non-null `retryable` boolean and `recovery.action` supported (P3 `retryable: false` bodies round-trip). Legacy `wire-codecs.json` `INVALID_ERROR_ENVELOPE` negative samples updated in `CatalogDtoCompatibilityTest` to assert mapped `INVALID_FIELD_TYPE`. |
| CatalogPage & detail statement | `decodeProblemPage` required only `items`/`total`; `OkHttpApiClient.getProblem` hardcoded `statement = ""` | `decodeCatalogPage` requires `items, total, page, pageSize` with bounds (`page >= 1`, `1 <= pageSize <= 100`); `decodeProblemDetail` maps wire `statement` (`vi` then `en` or string) and `published` (default true). |
| `levelId` string/integer duality | No game DTOs; clients would risk copying map string `"41"` into hint/run bodies | `decodeGameMap` and `decodeGameHintResponse` decode string `levelId` (`"41"`); `GameLevelDto.toRequestLevelId()` converts to `Int` and `parseGameHintRequest`/`parseGameRunRequest`/`gameHintRequestBody`/`gameRunRequestBody` require/emit bare JSON integer `levelId >= 1`. Verbatim string `"41"` rejects with live server code `INVALID_PROBLEM_ID`. |
| Submission record, history & cursor | Only `Verdict` partial enum; no `SubmissionRecord`/`CursorPage` codec | `SubmissionRecordDto` (`recordId` dual pattern 24-hex or lowercase UUID for UUIDv7 PK cutover, `lifecycle` 7 real values with display-fallback to `Unknown` and `lifecycleRaw`, `verdict` closed 8-or-null, `reasonCode` required-nullable, `runtimeId` fail-closed). `decodeHistoryPage`, `decodeCursorPage` (`nextCursor` required key, `null` iff `hasMore == false`), `parseRevisionPage` (exact `pageSize` and canonical base64url cursor round-trip rules) and `revisionPageCursor` (canonical JSON bytes matching server encoder). |
| `SubmissionRequest` / `RunRequest` | Not present on client | `parseSubmissionRequest` and `submissionRequestToBody` mirror `parseSubmissionRequest` (exact keys `UNEXPECTED_FIELD`, integer `problemId` → `INVALID_INTEGER`, `revisionId`/`source`/`idempotencyKey` UTF-8 byte bounds → `INVALID_STRING`, closed 7 `runtimeId` → `UNKNOWN_RUNTIME`, canonical `input` <= 65536 bytes → `INPUT_TOO_LARGE`; `problemId` always serialized as bare integer; `idempotencyKey` is a body field). |
| C17 runtime | Already 7 runtimes in `decodeRuntimeIdFailClosed`; `ProtocolLock.RUNTIMES` added as single source | C17 deferred (`c17Enabled: false`): exact 7 `cpp, python, java, javascript, postgresql, mysql, sysdesign_sim` from `version-lock-v1.json` `c17Defer.runtimes`. Client enum guard throws `UNKNOWN_ENUM_VALUE` at `runtimeId` for `"c"`/`"rust"`; request validator throws `UNKNOWN_RUNTIME` (matching server `400 UNKNOWN_RUNTIME`, fixture `submissions.c17Runtime.400`). |
| Soft/Sketch skin scope | Light/dark only tokens | `androidSkinAxis: "none-v1"` locked in `ProtocolLock.ANDROID_SKIN_AXIS`; Android keeps 4 combinations (`light/dark` × `vi/en`) with no `skin` field on core DTOs (verified reflectively). |

### Fixture and lock coverage in JVM/Robolectric tests

- `boundary-codecs.json`: **43/43** `BoundaryCodec` cases (HTTP `int64` decimal strings, `-0.0` IEEE-754 raw bits
  `8000000000000000` and `isNegativeZero` — `-0.0` IS supported in `BoundaryCodec.sampleValue`, UTF-8 byte 64/65
  multibyte/emoji limits, `Z` vs `+07:00` epoch-ms equivalence, locale fallback to `vi`, closed verdict enum, Pass-1
  precedence, non-object body) plus **22/22** standalone `int64Vectors` (`INT64_STRING_REQUIRED` on bare numbers/`null`).
- `problem-summary-cases.json`: **24/24** including TC-09 required rename `mode`→`executionMode` rejected at `mode`,
  optional `reviewNote` rename accepted, all 7 required-field deletions, null vs absent, display `mode` fallback,
  `runtimeId` fail-closed (`"c"` rejected) and validated-only omission.
- `session-error-cases.json`: **15/15** (`SessionPayload` 6 + `ErrorEnvelope` 9).
- `pagination-cases.json`: **17/17** `parseRevisionPage` cases and the 3-page `cursorTieBreakScenario` walk producing
  byte-identical `nextCursor` tokens and order with zero duplicates/skips (`nextCursor` null iff `hasMore == false`).
- `request-validation-cases.json`: **15/15** `parseSubmissionRequest` cases (including `'c'` and `'rust'` → `UNKNOWN_RUNTIME`).
- `route-samples.json`: real harvested catalog, `202` admission/replay, stored record, history, `game.map.200`,
  `game.hints.*`, `game.runs.probe` and error samples cross-checked against the codecs; `version-lock-v1.json` decisions
  cross-checked in `VersionLockV1AlignmentTest`; legacy `tc22-cases.json` and `wire-codecs.json` retained.

### Contract surfaces intentionally still `NOT_IMPLEMENTED` on Android

- **`ApiClient` Run/Submit/Cancel/Revision-history HTTP methods**: codecs and request validators exist and are fixture-tested,
  but `ApiClient` still exposes only `getCatalog`, `getProblem`, `getSession`, `refreshTokens`. Calling `/submissions`,
  `/submissions/runs`, `/submissions/{rid}/cancel`, revision `CursorPage` endpoints and bookmark POST from OkHttp and
  `data/submission`, `data/learning`, `data/game` repositories is **NOT_IMPLEMENTED** (Phase 12/13 scope).
- **P3 `receiptToken` durable store & retry header flow**: `receiptToken` and `idempotencyReplay` fields and
  `ErrorEnvelope.retryable`/`recovery` decode, and `p3-idempotency-cases.json` is read in unit tests to verify
  `activeDefaultUntilSigned.retentionDays == 0`, `ownerSignOff: "pending"`, every embedded `ErrorEnvelope` `body` and
  client non-blind-retry policy on P3/conflict/quota codes (`ErrorMapper.isClientRetryable`). Conditional P3 scenarios
  carry `currentlyLiveOnNode: false` and are never claimed as live-verified. Android P3 client retry state machine with
  durable `receiptToken` storage and `Idempotency-Retry: 1` header is **NOT_IMPLEMENTED** (and conditional P3 request
  bodies carrying `receiptToken` are not sent by the client — current `SubmissionRequest` keeps `additionalProperties: false`
  matching live v1). Active locked default until owner sign-off is `retentionDays: 0` (`CODENAVI_OPERATIONS_RETENTION_DAYS=0`,
  `mongoTtlEnabled: false`); P3 30-day retention is `conditional-P3-pending-owner-signoff` and is never assumed active.
- **Full `NavHost` graph and `History` screen UI**: `NavigateToHistory(problemId)` one-shot effect is implemented and
  tested at ViewModel level, but no NavHost route composable was stubbed out just to tick a checkbox.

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
| `:app:testDebugUnitTest` (57 tests across 15 suites, 0 failures, 0 errors, 0 skipped — incl. TC-11, TC-76, TC-77, RFC 7636, TC22 wire, Room 1→2, contrast, and all Phase 09 `mobile-v1` codec/session/pagination/request vectors + P3 error-envelope/retry policy checks + version-lock cross-checks + locale parity + deep-link latest-wins races) | PASS (JVM/Robolectric only; baseline was 29) |
| `:app:lintDebug` | PASS (0 errors, 12 warnings — dependency newer-version notices and `targetSdk 36` `OldTargetApi`) |
| `node --test tests/infra/folder-layout.test.mjs` | PASS (13/13) |
| `node infra/scripts/gates/boundaries.mjs` | PASS (exit 0) |
| `connectedDebugAndroidTest` / instrumented Compose UI tests on emulator (`emulator-5618` untouched, no `adb` used) | **NOT_RUN** (deferred to device-capable phase; all tests above run on JVM) |
| Compose native-graphics screenshot artifact (optional handoff evidence) | **NOT_RUN** (not captured to keep headless JVM suite deterministic) |
| Real OIDC login, Spring real session/bookmark validation (Phase 12), `assetlinks.json` publication on `codenavi.example.edu.vn` | **NOT_RUN** |
| TalkBack on physical device, real offline toggle, process death via OS (adb), classroom device survey | **NOT_RUN** (covered on JVM via state/store tests; hardware verification pending) |
| Hilt DI graph | **NOT_IMPLEMENTED** (manual `AppContainer`, see above) |
