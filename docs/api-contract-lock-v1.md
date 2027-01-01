# CodeNavi API & Client Contract Lock v1 (Phase 09)

- **Contract status:** `locked` for HTTP v1 compatibility rules and OpenAPI/YAML route surface; product-owner policy items carry `status: locked-default-pending-owner-signoff` (`ownerSignOff: "pending"`).
- **Sampled source commit:** `38503312131b9ee4ba583fd0113be9a55545c72a` (pinned constant in builder — never computed from moving `HEAD`, so `--check` passes identically before and after commit).
- **Advanced HEAD re-verification:** parallel foreign sessions advanced `HEAD` to `e182dd6866110d321b9811f50df56798079c3365` during this phase (commits touching Android/judge/SQL/CI/sysdesign, with zero changes to `route-catalog-v1.json` or `apps/api/src/transport/openapi.ts`). Lock `--check`, the 4 contract suites (37/37 pass including Kotlin JVM), the baseline 5-file command (46/46 pass) and the doc-links gate all pass on clean `git archive` exports of **both** `3850331...` and `e182dd6...` overlaid with only the deliverables listed below.
- **Authoritative policy:** [API compatibility policy](./api-compatibility-policy.md), [route catalog v1](./api-route-catalog-v1.md), [version catalog](./version-catalog.md), [data ownership & erasure](./data-ownership-erasure.md), [domain dictionary](./domain-dictionary-contexts.md), [architecture & journey flows](./architecture-journey-flows.md).
- **ADRs:** [ADR 0015 (Spring pure PostgreSQL modular monolith)](./adr/0015-spring-pure-postgresql-modular-monolith.md), [ADR 0016 (Go runner isolation & judge protocol)](./adr/0016-go-runner-isolation-profiles-and-judge-protocol.md), [ADR 0017 (Android native auth, Room, skin scope)](./adr/0017-android-native-auth-room-skin-scope.md), [ADR index](./adr/README.md).

## 1. Locked deliverables and single sources of truth

| Artifact | Path | Role |
| --- | --- | --- |
| OpenAPI 3.1.0 contract lock (deterministic LF YAML) | `packages/contracts/openapi/codenavi-v1.yaml` | Main HTTP lock: 72 `(method, path)` operations on 68 paths, `components.schemas`/`responses`/`securitySchemes`, decision blocks under `info.x-*` |
| Companion metadata + SHA-256 | `packages/contracts/openapi/codenavi-v1.meta.json` | Deterministic manifest: YAML SHA-256, counts, prod projection counts, dispositions, decision statuses |
| Route catalog input (unchanged) | `packages/contracts/openapi/route-catalog-v1.json` | 72 route entries with real handlers, `queryParams.consumedByParser`, `errorCodes`, `targetModule`, `disposition`, 13 `targetModules` |
| Protocol enum source | `packages/contracts/schema/protocol-v1.schema.json` | 7 runtimes (`runtime.enum`) and 8 verdicts (`verdict.enum`); builder asserts equality with lock constants |
| Worker job contract | `packages/contracts/judging/job-v1.schema.json` | `JobEnvelopeV1` / `ResultEnvelopeV1`, tagged `$int64` codec, verdict & runtime closed enums |
| Version lock JSON | `packages/contracts/version-lock-v1.json` | Exact verified library/runtime/toolchain/image pins + SHA-256 digests, verification states, 2 owner decisions, PK ruling, C17 defer, SDK lock; every key named `version` is a JSON string |
| Frozen mobile fixtures | `packages/contracts/fixtures/mobile-v1/` | `manifest.json` (LF-normalized SHA-256 of every fixture file), `route-samples.json`, `boundary-codecs.json`, `problem-summary-cases.json`, `session-error-cases.json`, `pagination-cases.json`, `request-validation-cases.json`, `p3-idempotency-cases.json` — all with **pre-recorded literal expected outcomes** |
| Pure deterministic builder | `tests/contracts/build-codenavi-openapi.mjs` | `buildCodenaviOpenApiDocument()`, `filterProdOpenApiDocument(doc)`, `buildOpenApiYaml()`, `findYamlCatalogParityIssues()`; `--check` compares LF-normalized bytes and registers **no** `node:test` tests |
| Verification suite | `tests/contracts/mobile-v1.test.mjs` | Fast lock/fixture/parity tests + non-skipped real JVM Kotlin decoder test |
| Kotlin JVM harness (source-only) | `tests/contracts/kotlin-mobile-client/` | `Main.kt` (explicit `JsonNode` pre-pass + real `treeToValue` materialization), generated `Models.kt`, `build.gradle.kts`, `settings.gradle.kts`, `gradle.properties`, `generate-models.mjs` (name deliberately not `*.test.*` so repo gate runner never executes it as a suite) |

### Determinism and line endings

- Builder is a pure function of committed inputs plus the fixed `SAMPLED_SOURCE_SHA` constant and pure `buildOpenApiDocument()`. It reads no clock, uses no randomness, and never shells out to `git rev-parse HEAD`.
- Custom YAML emitter sorts all mapping keys, double-quotes every key and every string scalar (so `"200"` response keys stay strings and YAML 1.1 scalars such as `yes`/`on` can never be mis-typed), escapes control characters without escaping non-ASCII text, and writes a single trailing `\n` with no `\r`.
- Verified by independent PyYAML `safe_load` (`python` with PyYAML 6.0.3): parsed YAML object deep-equals `buildCodenaviOpenApiDocument()`. On-disk file and `codenavi-v1.meta.json` pass `--check` after CRLF→LF normalization (repo `core.autocrlf=true`). Controller adds `packages/contracts/openapi/*.yaml text eol=lf` to `.gitattributes` at integration.

### Path key and server root convention

- `servers` is `[{ "url": "/" }]`, and `paths` keys are the **exact full mounted path templates** from `route-catalog-v1.json` (`/codenavi/api/v1/...` for 62 v1 API routes and `/system/health`, `/system/ready`, `/system/metrics`, `/healthz`, `/readyz`, `/metrics` for 6 non-v1 edge probes).
- `info.x-canonical-base-path` is `/codenavi/api/v1`. Because server URL is `/` and paths are full mounted paths, resolving `server.url + path` never double-prefixes `/codenavi/api/v1`. Android/Web clients configured with a sub-base URL `https://<host>/codenavi/api/v1` must join relative subpaths (e.g. catalog subpath), never concatenate `paths` keys onto that sub-base.

## 2. Route coverage, dispositions, aliases, and dev-only projection

### 2.1 Exact counts and dispositions

| Dimension | Count | Notes |
| --- | --- | --- |
| Total operations (`(method, path)`) | **72** | 100% of `route-catalog-v1.json.routes`; zero missing, zero phantom |
| Distinct `paths` keys | **68** | 62 under `/codenavi/api/v1` + 6 edge/system paths |
| Canonical operations (`legacyAlias: false`) | **60** | 58 normal + 2 dev-only |
| Legacy alias operations (`legacyAlias: true`) | **12** | 9 API aliases + 3 edge probe aliases |
| `x-disposition: keep` | **58** | 56 catalog `keep` + 2 catalog `dev-excluded` (kept for `devLocal`, excluded from prod projection) |
| `x-disposition: adapter` | **5** | Direct mapping from catalog `adapter` |
| `x-disposition: retire-with-date` | **9** | Catalog `sunset-with-deadline` (all 9 API aliases) |

`x-disposition` is restricted to the enum `keep | adapter | retire-with-date`; the original catalog value is preserved verbatim in `x-catalog-disposition` and mapping rules documented in `info.x-disposition-mapping`. The 2 `dev-excluded` routes therefore map to `keep` (kept on devLocal) **plus** `x-dev-only: true`, `x-prod-excluded: true`, `x-excluded-from-prod-client-schema: true` and `x-catalog-disposition: dev-excluded`.

Every operation carries: unique `operationId`, `tags`, `summary`, `description` (behavior + disposition + drift notes), `x-handler` and `x-handler-source`, `x-disposition` + `x-catalog-disposition`, `x-auth` + OpenAPI `security`, `x-native-auth` (`planned-phase-10` on API operations), `x-domain-scope`, `x-permissions`, `x-public-status`, `x-target-module` (always in the 13-module `route-catalog-v1.json.targetModules` set: `identity, catalog, authoring, submission, judging, game, contest, leaderboard, audit, learning, support, platform, app`), `x-owner`, `x-existing-tests` (verified to exist on disk), `x-cache`, `x-pagination`, `x-rate-limit`, `x-error-codes-all`, `x-enforced-undocumented-error-statuses-addressed`, and `x-openapi-drift-notes`.

Every `$ref` in the document resolves inside `components` (closed reference graph verified). All JSON responses reference a concrete schema in `components.schemas` via `$ref`, and all `>=400` JSON responses reference `ErrorEnvelope` and list `x-error-codes`. All `entry.errorCodes` `{status, code}` pairs from the catalog appear under the operation's `responses[status].x-error-codes`, covering both statically documented and middleware-enforced statuses (for example `401 AUTHENTICATION_REQUIRED` on `POST` submit, which static Node OpenAPI omitted).

**Module naming nuance (not a contradiction):** the 13-element `x-target-module` set above is the route-catalog ownership set (13 PG schema domains map to modules; `app` is composition root and `tutor` tables are reconciled in Phase 10). ADR 0015's *13 PostgreSQL schemas* are `identity, catalog, authoring, submission, judging, game, contest, leaderboard, audit, learning, support, tutor, platform` — `tutor` holds 5 tables and `app` is the Gradle composition root, so `learning`/`support` vs `tutor` subproject topology remains a tracked Phase 10 reconciliation item (see §12).

### 2.2 Aliases and retirement gates (no invented calendar dates)

All 12 alias operations declare `x-alias-of` (canonical `operationId` in the same document), `x-alias-target-path`, `x-alias-parameter-binding` (positional binding: k-th dynamic segment of alias binds k-th dynamic segment of canonical template, handling `{pid}` → `{problemId}` name drift), `x-sunset-policy`, `x-retire-condition`, `x-retirement-date-set: false`, and `x-sunset-gates`. **No calendar removal date is invented** at Phase 09 because production cohort telemetry attribution is `NOT_RUN`.

- **9 API aliases** (`x-disposition: retire-with-date`): removal allowed only when all 5 policy §5.2 gates pass:
  1. At least 30 continuous clean days of cohort telemetry (bounded `clientCohort` from gateway User-Agent offline attribution or `X-CodeNavi-Client` header; observation gaps >60 min excluded).
  2. Trailing 7-day mean `hits(alias)/(hits(alias)+hits(canonical)) < 0.1%` (`0.001`) AND no 1-hour window share `> 1%` (`0.01`) with `>= 100` requests/hour.
  3. No supported Android release in `>= 99.5%` of active devices makes 2xx alias calls over 7 days, and EOL-only devices account for `< 0.5%` DAU.
  4. Zero internal callers across Web, workers, infra, tests, runbooks and a clean staging probe.
  5. `Deprecation` and `Sunset` headers emitted for `>= 14` days before cutoff, rollback rehearsal completed, and API owner + Android/Web sign-offs. Only after measurement windows pass may a concrete `Sunset` calendar date be published.
- **3 edge probe aliases** (`/healthz` → `/system/health`, `/readyz` → `/system/ready`, `/metrics` → `/system/metrics`, catalog disposition `keep`): **excluded** from automatic Phase 22 client-alias sunset per policy §5.2. Load-balancer health checks and Prometheus scrape manifests must change in lockstep with reviewed infra manifests and owner sign-off. They are NOT counted among the 9 client aliases.
- **Root redirect (`GET` / wildcard `/` → `302 Location: /codenavi`)** is `excludedNonContract` in `route-catalog-v1.json` (the sole `nonContract` branch in `discoverRouteInventory()`) and intentionally absent from `paths`. Fixture `edge.root.redirect` records the real 302 response for transparency.

### 2.3 Dev routes and production client projection

The 2 dev routes (`GET` outbox inspection and `POST` role switch under `/dev` — exact keys in `meta.json` and `x-prod-excluded` ops) are dev-only. Live verification: on `devLocal: false` they return HTTP `404` with `error.code: "ROUTE_NOT_FOUND"` (even with a session cookie); CSRF middleware still guards unsafe methods. Pure `filterProdOpenApiDocument(doc)` removes `x-prod-excluded: true` operations and any emptied `paths` entries, yielding **66 paths and 70 operations** (58 prod canonical + 12 aliases) with no remaining `x-prod-excluded: true` flags.

## 3. Live-verified HTTP wire rules (measured on real Node, not assumed)

Samples in `route-samples.json` were harvested from a real `createApp` Node HTTP server listening on `127.0.0.1:0` (`MemoryStore`, `seedProblems: true`, synthetic users only, `csrfToken` replaced by a fixed non-secret marker, `Cookie`/`Set-Cookie` never stored, deterministic `X-Request-Id` values echoed by the server). Phase 22 prod/devLocal probes and a live re-probe on `127.0.0.1:0` cross-check them.

### 3.1 Envelopes, headers, cache, CSRF, auth

| Rule | Verified live behavior | Lock representation |
| --- | --- | --- |
| Error body | `{ "error": { "code", "requestId" } }` — **no** `message`, no stack/class names | `ErrorEnvelope.required = ["error"]`, inner `error.required = ["code", "requestId"]` (fixes static Node OpenAPI omitting `requestId`) |
| Request correlation | `error.requestId` equals `X-Request-Id` response header on all sampled errors; server generates 16 hex chars when header absent/invalid | `X-Request-Id` parameter documented (`^[A-Za-z0-9._-]{8,64}$` echoed) and response header documented |
| Cache & ETag | `sendJson` sets `Cache-Control: no-store`, `Content-Type: application/json; charset=utf-8`, `X-Content-Type-Options: nosniff`; `ETag` header is **absent** (`null`) | `Cache-Control: no-store` response header schema + `x-cache: { cacheControl: "no-store", etagEmitted: false }` |
| Retry-After on 429 | Current Node emits **no** `Retry-After` header (`retry-after: null` on real 429 `RATE_LIMITED` and `429 USER_QUEUE_QUOTA_EXCEEDED`); real 429 body is `{error:{code,requestId}}` without `retryable` field | `Retry-After` response header documented on every `429` with `x-currently-emitted-on-node: false`; client computes `retryable` locally per policy §3.5 |
| Client retryable table | `RATE_LIMITED`, `QUEUE_OVERLOADED`, `STORE_NOT_READY`, `CAPABILITIES_EMPTY` are retryable on safe methods (`GET`/`HEAD`/`OPTIONS`) OR POST carrying `idempotencyKey` ≥8 chars; other codes (including `USER_QUEUE_QUOTA_EXCEEDED`, `GAME_DAILY_RUN_QUOTA`-style quota codes, `IDEMPOTENCY_CONFLICT`, all P3 expiry codes) are not blind-retryable; 5xx handled with bounded backoff only per policy §3.5 | P3 bodies explicitly carry `retryable: false` and `ErrorEnvelope` marks optional `retryable`/`recovery` with `x-currently-emitted-on-node: false` |
| CSRF & Origin | CSRF middleware runs `assertSameOrigin` on **every** non-GET/HEAD/OPTIONS method (including public login/register): missing token → `403` `CSRF`; foreign `Origin` → `403` `ORIGIN_MISMATCH`. CSRF header name is `X-CodeNavi-CSRF` | `X-CodeNavi-CSRF` and `Origin` header parameters documented on **all 36 mutating operations** (verified count check via mutating filter); `Content-Type: application/json` required else `415 JSON_REQUIRED` |
| Session payload | `GET /auth/session` returns `{ domainId, csrfToken, user: null\|{id,name}, permissions: {author,publish,rejudge} }` (`user` required-nullable; devLocal adds `role`, `devLocal`). Guest `user` key is present with `null`. | `SessionPayload` schema `required: ["domainId","csrfToken","user","permissions"]`, `user` type `["object","null"]`. Legacy session alias serves same shape. |
| Login / register / logout | `POST /auth/login` → `200` `{ok:true,user,csrfToken}`; `POST /auth/register` → **`201`** same `reissuedSessionDto` (no `domainId` key); wrong password → `401 INVALID_CREDENTIALS`; `POST /auth/logout` → `200 {ok:true}` | `ReissuedSessionDto` (`required: ["ok","user","csrfToken"]`), `201` register and `200` login/register response mappings |
| Alias auth nuance | `GET` session alias is guest-readable | `security` on public operations is `[{cookieAuth: []}, {}]` (optional cookie session: guest allowed, cookie session elevates permissions); protected routes use `[{cookieAuth: []}]`; metrics routes include `metricsBearer` scheme |

### 3.2 Catalog, bookmark, submissions, revisions

- **Catalog filters and clamping (no silent 400 assumption):**
  - `page` and `pageSize` are **clamped, not rejected** by `catalog-service.ts`: `page` clamped into `1..100000` (`Math.floor(Number(page)) || 1` lower bound 1) and `pageSize` into `1..100` (non-finite → `20`, default `20`). Verified live: `?page=0&pageSize=101` returns **HTTP 200** with `page: 1, pageSize: 100` (`catalog.problems.clampedPage200` fixture).
  - `difficulty` accepts `easy|medium|hard`; `progress` accepts `unattempted|attempted|solved`; `mode` outside `MODES` is silently ignored by the service (`enum` documented in YAML, drift note recorded); `q` trimmed max 100 chars; `tag` max 50 chars; `sort` exists in static OpenAPI but is **not consumed** by the service (`x-consumed-by-parser: false` where applicable).
  - Catalog page envelope is `{ items, total, page, pageSize }` (`CatalogPage`). Items include `bestStars` (can be `null` or number), `bookmarked`, and all required `ProblemSummary` slice fields; item schemas reference `ProblemSummary` with `additionalProperties: true` (forward-compatible).
- **Bookmarks:** `POST` bookmark requires exact single key `bookmarked` boolean; non-boolean (`"yes"`) or extra keys → `400 INVALID_BOOKMARK` (live fixture); guest → `401 AUTHENTICATION_REQUIRED`; success → `200` `BookmarkResponse { problemId, bookmarked }`.
- **Submission request DTO (`SubmissionRequest` / `RunRequest`):**
  - `additionalProperties: false` matching `exactKeys` (unknown key → `400 UNEXPECTED_FIELD`).
  - `problemId`: JSON integer `>= 1` (never string `"1"`).
  - `revisionId`: `1..128` pattern `^[a-zA-Z0-9_-]+$` (`minLength` measured in UTF-16 code units, `maxLength` in UTF-8 bytes — exact `string()` semantics in `packages/contracts/index.cjs`).
  - `runtimeId`: closed 7 runtime enum, unknown (including `'c'` for C17 and `'rust'`) → `400 UNKNOWN_RUNTIME` (`x-enum-mode: security-fail-closed`).
  - `source`: `minLength: 1` (`""` → `400 INVALID_STRING`) and max **262144 UTF-8 bytes** (`x-max-length-unit: utf8-bytes`; verified 262144 ASCII / 131072 × 2-byte chars accepted, 262145 rejected).
  - `idempotencyKey`: **body field** (not an `Idempotency-Key` header), `8..128`, pattern `^[a-zA-Z0-9_-]+$`; `<8` chars → `400 INVALID_STRING` (live fixture). Fixes static OpenAPI `minLength: 1` drift.
  - `input`: optional canonical JSON `<= 65536` bytes in `parseSubmissionRequest` (`INPUT_TOO_LARGE`), restricted to Run only in controller path (`400 INPUT_ONLY_FOR_RUN` on graded submit — enforced in controller, not in `parseSubmissionRequest`; documented in fixture).
- **Submission admission & history:**
  - `POST` run and submit endpoints (`POST` on submission collection, run subpath, legacy `/runs` alias, and game run endpoint) return **`202`**. Response is a `publicRecord` projection (`SubmissionAccepted` / `GameRunAccepted`): initial admission has `lifecycle: "queued"` and `verdict: null`, `reasonCode: null`, `generation: 1`, `sequence: 0`, `source` string present on admission/owner view, `recordId` a string, `timeMs: 0`, `memoryKiB: 0`, `cleanupPending: false`.
  - **202 is never an assertion of AC.** 202 response schemas omit any `'AC'` const/enum on `verdict`, set `x-verdict-ac-allowed-at-admission: false`, and all 202 examples carry `verdict: null`. Clients must poll submission record status / result rather than interpreting 202 as accepted-by-judge.
  - In-window idempotent replay (same key + same canonical payload fingerprint inside retention window) returns `202` with the **same** `recordId` and 0 new records/tasks (verified live `submissions.runs.replay202`). Same key + different source → `409 IDEMPOTENCY_CONFLICT` (live `submissions.runs.conflict409`; static OpenAPI also listed stale `REVISION_CONFLICT`, recorded in drift notes).
  - History `GET` on submissions returns `{ items, page, pageSize, total }` (`HistoryPage`, server fixed `pageSize: 20`), while revision history uses **keyset cursor** below. Cancel returns `200` updated `publicRecord` (`canceled` lifecycle).
  - `lifecycle` closed set on lock is the **7 real domain values**: `queued, preparing, compiling, running, checking, finished, canceled` (from `primitives.cjs` `ACTIVE` + `TERMINAL` and repository writes). Static Node OpenAPI wrongly listed `failed` (which is an execution status, not lifecycle) and omitted `preparing`/`compiling`/`checking` — fixed and documented in `x-static-openapi-drift-fixed`.
  - `verdict` on stored `SubmissionRecord` is `null` or one of the **8 closed verdicts** `AC, WA, CE, RE, TLE, MLE, OLE, SE` (identical to `protocol-v1.schema.json` and `job-v1.schema.json`). Node `STATUS` numeric constants (`0..30` legacy internal store codes) are NOT HTTP verdict strings. Custom Run completion has `executionStatus: 'completed'` with `verdict: null` and `runOutput` (non-AC verdict is only set on judged submissions). Legacy numeric status codes must never be exposed as verdict on Spring.
- **Revision keyset pagination (`CursorPage`):**
  - Query params `cursor` and `pageSize` are consumed by `parseRevisionPage` but were missing from static OpenAPI query list — included in lock with `x-consumed-by-parser: true` and `x-in-static-openapi: false`.
  - `pageSize` omitted defaults to `20`; numeric string `"20"` accepted; `0`, `101`, `-1`, `"abc"`, leading-zero `"01"` → `400` `INVALID_PAGE_SIZE`.
  - `cursor` omitted (`undefined`) = first page (`before: null`). Explicit `cursor: ""`, `cursor: null`, non-base64url, oversized (`>1024` bytes), non-canonical encoding (e.g. appended `=` padding), wrong `domainId` or `problemId`, or wrong `v`/`revisionId`/`createdAt` shape → `400` `INVALID_REVISION_CURSOR`. Parser re-encodes `canonicalJson(value)` to base64url and requires exact string round-trip (no padding, no alternate JSON representations).
  - Cursor payload: `{ v: 1, domainId, problemId, createdAt: "<ISO .SSS Z>", revisionId: "<36-char lowercase hex UUID>" }` encoded base64url; `revisionPageCursor` emits deterministic bytes. Cursor is a **position token, never an authorization token**.
  - Sort order `(createdAt DESC, revisionId DESC)`, collation `simple`, tuple predicate `(created_at, id) < (?, ?)`. Fixture `cursorTieBreakScenario` has 3 revisions sharing the exact timestamp and proves tie-break by `revisionId DESC` with zero duplicates/skips across 3 pages of size 2.
  - `CursorPage` `required: ["items","pageSize","hasMore","nextCursor"]`: `nextCursor` key always present, `null` iff `hasMore === false` (global Jackson `NON_NULL` would break this).
  - `serverNow` clock anchoring: live `publicContest` (`GET` contest detail) exposes `serverNow` (`PublicContest` schema) for client clock skew correction of contest windows. Live scoreboard and revision `CursorPage` do **not** include `serverNow` (`CursorPage` serverNow absence and scoreboard `generatedAt` behavior recorded explicitly in `pagination-cases.json` `serverNowContract` and schemas). Scoreboard uses `generatedAt` (response build time, differs per request — policy §2.2 compares scoreboard ignoring `generatedAt`) plus `frozen` and `cutoffAt` (`cutoffAt = freezeAt` while frozen; `endAt` on unfrozen `full=true` board). Clients anchor contest clock from contest detail `serverNow`, never from local device clock or scoreboard `generatedAt`.

### 3.3 Scoreboard and leaderboard ordering

- `computeScoreboard` ACM order: `solved` DESC, `penaltyMinutes` ASC, `lastAcceptedAt` ASC (nulls last), `uid` ASC; ties in `(solved, penaltyMinutes)` share `rank`. Rows contain `{ uid, displayName, attempts, solved, penaltyMinutes, lastAcceptedAt, rank, problems }` plus envelope `{ contestId, scoring, generatedAt, frozen, cutoffAt, participantCount, rows, projection }`. Unregistered users are excluded from rows (`participantCount` reflects standings set per query).
- Scoreboard query parameter read by the real `scoreboardQueryDto` is **`full`** (NOT static OpenAPI's `includeFrozenOut`). `?full=true` by contest creator or staff with `rejudge` permission returns unfrozen full scoreboard (`frozen: false`); by non-creator non-staff it returns **`403 PERMISSION_DENIED`** (live verified `contests.scoreboard.fullTrueNonCreator`). Both `full` (consumed) and static `includeFrozenOut` (flagged `x-consumed-by-parser: false`) are documented in parameters with drift notes.
- Practice leaderboard and its legacy alias return `{ generatedAt, total, items, projection }` with `limit-only` query pagination (`?limit=5` supported). Alias body matches canonical apart from per-request `generatedAt`.

### 3.4 Game DTOs and the critical `levelId` type drift

**CRITICAL WIRE DRIFT (live-proven in fixtures `game.map.200` and `game.hints.stringLevelFromMap`):**
- `GET` game map returns `levels[].levelId` as a **string** (`"41"`), and `POST` game hint response echoes `levelId` back as a **string** (`"41"`, plus `capped`, `opened`, `stars`, `tiers`, `totalStars`).
- `POST` game hints and `POST` game runs request DTO `assertLevelId` requires JSON **integer** `levelId >= 1`. Passing `"41"` copied verbatim from game map into hints returns **`400 INVALID_PROBLEM_ID`**; passing integer `41` returns **`200`**.
- Lock representation: `GameMapResponse` derived schema preserves string `levelId` on map levels (`x-game-level-id-drift` documents it), `GameHintRequest` and `GameRunRequest` require integer `levelId` with explicit drift warning on the property. Android/Spring clients must convert map `levelId` string to integer before calling hint/run endpoints until Phase 10–15 reconciles serialization (never silently coerce on server v1 without policy review).

Other game facts verified live:
- Game hint tiers: `nudge`, `diagram`, `solution`; unknown tier → `400 INVALID_HINT_TIER`; algorithm level (`problemId`/level `1`) → `400 HINT_UNSUPPORTED`.
- Game weekly window uses Vietnam week (`Asia/Ho_Chi_Minh` Monday `00:00`): sample `window.start = "2026-12-27T17:00:00.000Z"` (Sunday 17:00 UTC) to `end = "2027-01-03T17:00:00.000Z"`, `weekKey: "2026-W53"`.
- `/game/runs` body (`GameRunRequest`, `additionalProperties: false`) requires `levelId` (integer), `revisionId`, `runtimeId`, `topology` (string, max 262144 in UTF-16 code units **and** UTF-8 bytes), `idempotencyKey` (8..128). `topology` is the serialized JSON string submitted as `source` internally; internal submission purpose is `'submit'`, mode `system_design`, so game runs count toward submission/judge quotas and return `GameRunAccepted` = `publicRecord` + `quota { counted, runsUsed, limit }`.
- `/game/runs` validation/enforcement order on non-devLocal: `assertFields` (`UNEXPECTED_FIELD`) → topology `.length` check → `assertLevelId` → format checks → verified email gate (`403 EMAIL_VERIFICATION_REQUIRED`) → required `revisionId`/`runtimeId`/`idempotencyKey` via `parseSubmissionRequest` (`400 INVALID_STRING` on missing/short key — proven on devLocal bypass) → HTTP rate limit (20 per 60s per user — separate from daily game run budget of 100 Vietnam-day runs) → `authorizeProblem` → daily budget reservation → `submit(purpose='submit')` → commit (`202` with `quota`), releasing reservation on failure.

## 4. Cross-language codecs, `null` vs `absent`, and TC-09

All rules below are enforced identically by:
1. An **independent JS schema-driven validator** in `tests/contracts/mobile-v1.test.mjs` (interprets `components.schemas` flags from YAML-parsed JSON; checked against frozen `expected` literals).
2. A **real JVM Kotlin decoder harness** (`Main.kt`) running **Kotlin `2.4.21`** and **Jackson `3.1.9`** (`tools.jackson.core:jackson-databind:3.1.9` + explicit `tools.jackson.module:jackson-module-kotlin:3.1.9` + `com.fasterxml.jackson.core:jackson-annotations:2.21` + `kotlin-stdlib`/`kotlin-reflect` `2.4.21`) on **Azul Zulu JDK `25.0.2`** (`JAVA_HOME=C:\Program Files\Zulu\zulu-25`; default PATH `java` is non-LTS `26.0.1`, so JDK is pinned explicitly).
   - Stage A: explicit `JsonNode` pre-pass — Pass 1 `node.has(key)` for every `schema.required` entry in schema order before any value check; Pass 2 value/codec checks in sorted property name order.
   - Stage B: `mapper.treeToValue(node, GeneratedKotlinDataClass::class.java)` into generated Kotlin data classes whose required non-null properties have **no default values** (generated from `components.schemas` by `generate-models.mjs`), plus typed value assertions and IEEE-754 bit equality on `sampleValue`. A materialization failure on a pre-pass-accepted case throws and aborts the JVM with non-zero exit — never counted as a rejection pass.

### 4.1 Codec table (pre-recorded boundary cases)

| Concern | Contract rule & wire codes | Verified boundary cases in `boundary-codecs.json` |
| --- | --- | --- |
| HTTP `int64` | Decimal string only (`^-?(?:0\|[1-9][0-9]*)$`, never `"-0"` or leading zeros or `+`). Non-string (incl. bare JSON number) → `INT64_STRING_REQUIRED`; bad lexical form → `INVALID_INT64_ENCODING`; outside `[-9223372036854775808, 9223372036854775807]` → `INT64_OUT_OF_RANGE` | `9007199254740993`, `-9007199254740993` (in standalone 22-vector table cross-checked with both Phase 22 clients), max/min int64, ±1 overflow, bare JSON numbers, `"-0"`, `"01"`, `"+5"`, `" 5"`, `"5.0"`. (`null` on non-nullable `value` → `INVALID_FIELD_TYPE`.) Tagged `{"$int64": "..."}` form belongs ONLY to worker/job codec, not HTTP decimal-string codec |
| Float `-0.0` vs `0.0` | Preserve IEEE-754 sign of zero; emit bits hex + `isNegativeZero` in normalized decoded map | Raw wire token `"sampleValue":-0.0` (explicit raw string, because `JSON.stringify(-0)` erases sign to `0`) decodes to bits `8000000000000000`, `isNegativeZero: true`; `"0.0"` decodes to `0000000000000000`, `false`; `-1.5` bit exact. Server `apiJson` preserves `-0.0` (`'{"positive":0,"value":-0.0}'`) — cross-checked live against `primitives.cjs` |
| String length units | `label` has `maxLength: 64` with `x-length-unit: utf8-bytes` (`minLength: 1`). Byte length violation → `INVALID_STRING_LENGTH` (plain non-bounded strings use `INVALID_FIELD_TYPE` like Phase 22 decoders) | `'é'` (U+00E9) × 32 = **64 UTF-8 bytes** → accept; `'é'` × 33 = **66 bytes** but only 33 UTF-16 code units → **reject** `INVALID_STRING_LENGTH` (catches Java/Kotlin/JS `.length` misuse); `'😀'` (surrogate pair) × 16 = 64 bytes accept vs × 17 = 68 bytes reject; ASCII 64/65; empty string min 1 |
| Instants & timezones | ISO-8601 with explicit `Z` or `±HH:MM` offset required (`x-emit-epoch-ms`). Non-string → `INVALID_FIELD_TYPE`; naive datetime without zone or garbage → `INVALID_INSTANT`. Decoded `createdAt` = epoch milliseconds integer | `2026-12-27T17:00:00.000Z` and `2026-12-28T00:00:00.000+07:00` produce **byte-identical decoded `data` maps** (same epoch ms `1798390800000` — linked pair `linkedCaseId` + deep equality check); `-07:00` offset case; naive `'2026-12-27T17:00:00.000'` rejected |
| Locale | `locale` supported `["vi","en"]`; unknown strings fall back to `"vi"` (`x-locale-fallback`), emitting `localeFallback: true` | `'vi'`, `'en'` direct; `'fr'`, `'en-US'`, `'VI'`, `''` all resolve to `'vi'` with `localeFallback: true` — cross-checked against real `setLocale`/`getLocale` from HEAD `apps/web/src/core/i18n/i18n.mjs` (imported via `data:` URL from `git show`). Non-string `null` rejected `INVALID_FIELD_TYPE` (schema type `string`) |
| Enums | Display enum (`mode`, `lifecycle`): unknown string → `mode: "unknown"`, `modeRaw: <raw>`, `enumDegraded: true` (`x-enum-mode: display-fallback`); non-string → `INVALID_FIELD_TYPE`. Security/execution and closed verdict enums (`runtimeId`, `verdict`): unknown string → `UNKNOWN_ENUM_VALUE` fail-closed (`x-enum-mode: security-fail-closed` / `closed-fail-closed`); nullable `verdict` accepts explicit `null` | `mode: "quantum_circuit_v9"` degrades cleanly; `mode: 123` fails type; `runtimeId: "c"` → `UNKNOWN_ENUM_VALUE` on `runtimeId` (validated fail-closed via `x-validated-only`, not emitted in typed `ProblemSummary` output — matching Phase 22 decoders); `verdict` all-8/null accepted, `"XP"` fails closed, numeric `1` fails type |
| `null` vs `absent` | Presence always tested via `Object.hasOwn` (JS) or `node.has` (Kotlin/Jackson `JsonNode`), never truthiness. Required-nullable keys (`user`, `bestStars`, `nextCursor`, `verdict`) must be present even when null. Optional non-nullable fields (`reviewNote`, `publishedAt`, `archivedAt`) may be absent (`omit-only`) but explicit `null` rejects `INVALID_FIELD_TYPE` | Live guest `user: null` accepted with `user` key in output; deleting `user` key rejects `MISSING_REQUIRED_FIELD` at `user`. `bestStars: null` accepted vs key deleted rejected. `reviewNote: null` rejected `INVALID_FIELD_TYPE` while `reviewNote` absent accepted and omitted from `data`. P3 `ErrorEnvelope` `retryable: false` and `recovery.action` round-trip |

**Global Jackson `NON_NULL` ban (hard rule):** never configure `spring.jackson.default-property-inclusion=non_null`, `setSerializationInclusion(JsonInclude.Include.NON_NULL)` or mapper default inclusion `NON_NULL` globally — it strips `user: null`, `bestStars: null`, `verdict: null`, `nextCursor: null` and turns required-null keys into absent keys. Use property-level `NON_NULL` only on omit-only optional fields (`publishedAt`, `archivedAt`). The Kotlin harness configures **no** global inclusion override and asserts required-null keys survive in its serialized `data` output.

### 4.2 TC-09 proof (required vs optional rename, deletion from schema `required`)

Fixture: `packages/contracts/fixtures/mobile-v1/problem-summary-cases.json` (`24` cases, cross-checked against Phase 22 `web-legacy` and `client-next` decoders except the explicit multi-fault Pass-1 precedence case where our two-pass rule intentionally runs all presence checks first).

| Case ID / mutation | Intact schema result (JS + real JVM Kotlin) | Why |
| --- | --- | --- |
| `tc09-rename-required-mode-to-executionMode` (`mode` removed, `executionMode` added with valid value) | **Reject** `MISSING_REQUIRED_FIELD`, `field: "mode"` (`accepted: false`) | `mode` absent on wire; `executionMode` is only an unknown additive field. Both Phase 22 decoders also reject `MISSING_REQUIRED_FIELD` |
| `ps-delete-required-<field>` (7 cases, one per required field) | **Reject** `MISSING_REQUIRED_FIELD` with exact field name | Required list fully load-bearing |
| `tc09-rename-optional-reviewNote-to-reviewComment` (`reviewNote` present with value then renamed) | **Accept**; `data` omits `reviewNote` and `reviewComment` | `reviewNote` optional: rename of an optional field is not a breaking change on response decode |
| `tc09-add-unknown-optional-field` | **Accept**; `data` identical to typed output (extra fields ignored) | Additive-only v1 (`additionalProperties: true` on responses) |
| `tc09-schema-deletion-target-proof` + test-time `required` mutation removing `'mode'` from `ProblemSummary.required` | **Unmutated schema:** both JS validator and JVM Kotlin harness reject `MISSING_REQUIRED_FIELD` at `mode`. **Mutated schema bundle (passed to JVM `--schemas` file with `--schema-only`):** both Stage-A validators accept (`accepted: true`), and asserting `deepEqual(mutatedRow, frozenNegativeExpected)` throws | Proves negative cases genuinely exercise schema `required`, not a hidden hardcoded Stage-A check. Full default JVM mode also materializes into static non-null Kotlin data classes, which independently refuse missing non-null `mode` via Jackson Kotlin `KotlinInvalidNullException` (defense-in-depth layer reported as `KOTLIN_MATERIALIZATION_REJECTED` if Stage A is ever weakened). The lock test asserts unmutated rejects and mutated accepts, asserts comparing mutated-schema output against frozen negative `expected` fails, and checks `generate-models.mjs --check` + `models-manifest.required` deep-equals YAML `required` + non-default `Models.kt` constructor parameters — so deleting a required field from schema `required` fails multiple independent gates |

Kotlin `Main.kt` decoding error-code mapping is schema-driven on pre-pass (`MISSING_REQUIRED_FIELD`, `INVALID_FIELD_TYPE`, `INT64_*`, `INVALID_STRING_LENGTH`, `INVALID_INSTANT`, `UNKNOWN_ENUM_VALUE`, `INVALID_BODY_SHAPE`); Jackson Kotlin module exception class differences (`tools.jackson.module.kotlin.KotlinInvalidNullException` in Jackson 3 rather than Jackson 2's `MissingKotlinParameterException`) cannot leak unstable codes because Stage B is only entered after Stage A passes.

## 5. Worker / judge boundary contract (`job-v1`)

- Worker job/result envelopes follow `packages/contracts/judging/job-v1.schema.json` (`JobEnvelopeV1`, `ResultEnvelopeV1`); HTTP contract lock records `schemaVersion: 1` and `contractVersion` pointer in `info.x-worker-contract`.
- Worker tagged int64 (`{ "$int64": "<decimal>" }` in `packages/judge-algorithm/src/codec.ts` and `job-v1-reference.mjs`) is distinct from HTTP `int64` decimal strings — both share lexical/range rules but have different JSON wrappers and error context. HTTP v1 never switches wire form to tagged `$int64` without a version bump.
- 7 runtimes (`cpp, python, java, javascript, postgresql, mysql, sysdesign_sim`) and 8 verdicts (`AC, WA, CE, RE, TLE, MLE, OLE, SE`). Infrastructure errors (sandbox timeout of runner itself, OOM of runner supervisor, infrastructure startup failure, runner crash before executing candidate code) map to **infrastructure failure / retryable job failure codes and `reasonCode`**, **never** fabricated candidate verdict `CE` or `WA` (behavior contract owned by Phase 04/16; negative fixture exists in `packages/contracts/fixtures/judging/`).
- Safe public result filtering keeps `packages/contracts/index.cjs` `safePublicResult` allowlist (`expected`, `testdata`, `leaseToken`, hidden markers never leak into HTTP DTOs); Spring controllers must map explicit response DTOs, never serialize internal entities (`policy` §6.3 item 6).

## 6. Decision 1 — `submission.operations` retention & expired-key replay (P3)

- **Status / sign-off:** `status: "locked-default-pending-owner-signoff"`, `ownerSignOff: "pending"` in `version-lock-v1.json` (`contractLockDecisions.operationsRetention`), `codenavi-v1.yaml` (`info.x-contract-decisions[0]`), and `p3-idempotency-cases.json`.
- **Active default until owner signs off:**
  - `CODENAVI_OPERATIONS_RETENTION_DAYS=0` (`retentionDays: 0`, `defaultRetentionDays: 0`), `mongoTtlEnabled: false`. Live Mongo `codenavi.operations` currently has **0 TTL indexes** — keep it that way.
  - **Zero receipts lost, zero silent re-admissions after expiry** while default `0` holds. No behavior change ships without explicit owner sign-off.
  - **Mongo TTL caveat:** Mongo TTL indexes always delete the **entire document** — a TTL can never delete a subfield (`pendingRecord`) while keeping a receipt. Therefore subfield clearing must be an explicit `$unset` sweeper (on Node/Mongo only), never a TTL index; PostgreSQL uses SQL column updates / partition management, never Mongo TTL.

### 6.1 Conditional P3 target policy (only after sign-off)

| Parameter / rule | Locked P3 value |
| --- | --- |
| Source code in operations | **Forbidden in `submission.operations` on PG** (only key hash, request fingerprint hash, `record_id`, timestamps, `expires_at`; pending staging code/payload columns if any are cleared on abandon). S5 source erasure sets `record_payloads.source_code = NULL` / `source: null` on record view while keeping `records` row |
| Unmaterialized pending sweep | Every **5 minutes** (`sweepCadenceSeconds: 300`), batch **`<= 500`** (`FOR UPDATE SKIP LOCKED` on PG); reservations older than **24h** without materialized `record_id` marked `state = 'abandoned'` **before** clearing staging code/payload columns in the same transaction (receipt row itself is NOT TTL-deleted). On Mongo only (if ever run there) `$unset` `pendingRecord` after `state=abandoned` |
| Receipt metadata retention | **30 days** (`receiptRetentionDays: 30`), `expires_at = ready_at/closed_at + 30 days` |
| PG expiry mechanism | Queries always filter `WHERE expires_at IS NULL OR expires_at > now()`; physical removal via monthly `RANGE` partition `DETACH PARTITION CONCURRENTLY` + `DROP TABLE` (or bounded `expires_at` sweeper) — never Mongo TTL on PG |
| Client retry marker & token | On re-dispatch of an already-sent run/submit client sends header **`Idempotency-Retry: 1`** and stores `receiptToken` (optional field in initial `202`, format `<recordId>.<HMAC-SHA256(receiptSecret, domainId\|uid\|keyHash\|recordId)>`; `receiptSecret` is separate from session secret and `K_erasure` erasure key). Both headers/fields are marked `x-p3-proposal: true` / `x-currently-emitted...: false` in OpenAPI because they are **not live on Node today** |

### 6.2 Pre-recorded replay/expiry outcome matrix (`p3-idempotency-cases.json`)

| Scenario | HTTP status | Code / marker | Side effects & client action |
| --- | --- | --- | --- |
| First-time admission (key unseen) | **202** | `lifecycle: queued`, `verdict: null` | 1 record + 1 task created (admission run path quota rules per route); `receiptToken` returned in initial 202 under P3 |
| Receipt alive, same fingerprint (in-window retry) | **202** (via Run/Submit admission controller) | Same `recordId`, stored record view, `verdict` from stored record (null while queued) | 0 new operations / records / tasks / quota; mismatching fingerprint → `409` `IDEMPOTENCY_CONFLICT` (`retryable` false client-side) |
| Receipt alive, operation `abandoned` after 24h sweep | **410** | `IDEMPOTENCY_OPERATION_ABANDONED`, `retryable: false` | 0 new rows/quota; client must not auto-retry — requires explicit user confirmation with a new key |
| Receipt row **expired/missing**, valid `receiptToken`, `records` row still exists (even S5 source-erased) | **200 OK** | Stored `publicRecord` (`source: null` after S5) + `idempotencyReplay: "receipt-after-key-expiry"` | **0 new operations, 0 new records, 0 new tasks, 0 quota charged.** Verified `receiptToken` HMAC binds `domainId\|uid\|keyHash\|recordId` and matches request key |
| Receipt row **expired/missing**, valid `receiptToken`, `records` row **hard-deleted** | **410 Gone** | `IDEMPOTENCY_RECEIPT_EXPIRED`, `retryable: false` (`body` pre-recorded and validated against `ErrorEnvelope`) | Never create a new submission; inform user record was deleted after retention/erasure |
| Receipt row **expired/missing**, **no** valid `receiptToken`, **with** `Idempotency-Retry: 1` | **409 Conflict** | `IDEMPOTENCY_KEY_EXPIRED`, `retryable: false`, `recovery.action = "RESUBMIT_WITH_NEW_IDEMPOTENCY_KEY_AND_EXPLICIT_CONFIRM"` | **Never blind-admit a new submission** from an expired bare key. Require explicit user confirm and a fresh `idempotencyKey` |
| Key unseen/missing and **NO** `Idempotency-Retry: 1` header | **202** | Normal first-time admission | Genuine first request is admitted normally; only retry-asserted requests get `409 IDEMPOTENCY_KEY_EXPIRED` |

- **Reversible rollback trigger:** if canary `409 IDEMPOTENCY_KEY_EXPIRED` rate exceeds **`0.1%` of retries** (or 410 expiry spike), extend `expires_at` on surviving receipt rows before raising key TTL, pause monthly partition `DETACH/DROP`, or reset `retentionDays` to `0` / drop TTL index **without deleting surviving receipts**.

## 7. Decision 2 — Soft/Sketch skin scope on Android vs Web

- **Locked default:** `androidSkinAxis: "none-v1"` (`locked-default-pending-owner-signoff`, `ownerSignOff: "pending"`). Web keeps all **8** combinations (`Theme(light/dark)` × `Skin(soft/sketch)` × `Locale(vi/en)`); Android v1 keeps **4** combinations (`light/dark` semantic color tokens via `CompositionLocal` × `vi/en`), with **no `skin` field added to core DTOs**.
- **Optional port (never scheduled by default):** `program: "ANDROID-SKIN-SOFT-SKETCH"`, `milestone: "11"` (string), `optional: true`, **`activeByDefault: false`**, duration **`4–7` days** (`minDays: "4"`, `maxDays: "7"`, numeric `estimatedDaysMin: 4`, `estimatedDaysMax: 7`) — counted **once** at milestone `11` (target decision milestones `27`/`76` referenced in YAML block); **0 days** in Phase `05` and Phase `13` (`countedInPhase05: false`, `duplicatedInPhase13: false`). Consistent with [ADR 0017](./adr/0017-android-native-auth-room-skin-scope.md).

## 8. Primary key ruling (UUIDv7 vs `BIGINT GENERATED ALWAYS AS IDENTITY`)

Status `locked-default-pending-owner-signoff` (`ownerSignOff: "pending"`). Resolves the `plan.md` line 2393 mention of UUIDv7 together with `BIGINT GENERATED ALWAYS AS IDENTITY` against ADR 0015 Open decisions #1 and group 19A DDL by **role of the key**:

| Key role | SQL type & generation | HTTP wire & rationale |
| --- | --- | --- |
| Aggregate / public entity PKs (`identity.users`, `catalog.*`, `submission.records`, `submission.operations` public key, etc.) | **`UUID`**, generated **application-side as UUIDv7** via `com.github.f4b6a3:uuid-creator` **`6.1.1`** (`UuidCreator.getTimeOrderedEpoch()`) | String (canonical 36-char lowercase UUID). **Why app-side:** PostgreSQL `17.12` has **no built-in `uuidv7()`** (built-in `uuidv7()` arrives in PostgreSQL 18) and stock `postgres:17-bookworm` image does **not** bundle `pg_uuidv7` extension; PG 17.12 provides `uuid_extract_version()` / `uuid_extract_timestamp()` inspection functions. JDK 24/25 `java.util.UUID` still has no UUIDv7 factory. `uuid-creator 6.1.1` is locked with verified SHA-256 |
| Hashed session / OIDC state / token lookup PKs (`identity.sessions`, `identity.oidc_states`) | **`CHAR(64)`** (HMAC / SHA-256 hex hash key with `expires_at > now()` lookup + sweeper) | **Never exposed on HTTP.** Cookie carries opaque random token; DB stores hash |
| Internal sequence / append-only / partition-local sequence keys (`submission.record_histories` internal seq id, internal audit sequence columns per DDL) | **`BIGINT GENERATED ALWAYS AS IDENTITY`** | If ever serialized on HTTP, encoded as **`Int64Decimal` decimal string** (TC-22 rule), never bare JSON number. Audit partition boundary key is composite per DDL `(created_at, id)` |
| Natural composite PKs on state/projection tables | Composite natural PKs per DDL (e.g. `game.runs`, `leaderboard.user_profiles`, `tutor.daily_budgets`) | Preserve DDL uniqueness invariants; never add surrogate IDs that weaken unique invariants |

Additional PK and foreign-key rulings:
- **ObjectId 24-hex is removed as a target DB primary key** (`objectId24HexAsTargetDbPk: false` / `legacyObjectId24HexRemovedAsTargetDbPk: true`).
- **HTTP `recordId` compatibility mapping (`legacyRecordIdHttpMapping`):** wire type stays `string` matching `^([a-f0-9]{24}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$` (aligned with `job-v1.schema.json` `$defs.recordId` pattern). Cutover rule:
  1. Persistent cutover mapping table `submission.legacy_record_ids(legacy_hex CHAR(24) UNIQUE, record_uuid UUID UNIQUE)` (inside `submission` schema — no cross-schema FK) maps every migrated legacy 24-hex `recordId` 1:1 to its new UUIDv7 `records.id` so old URLs, bookmarks, deep links and retries resolve deterministically without reformatting stored legacy keys.
  2. PG-native new records emit canonical UUIDv7 strings on HTTP. Any legacy client surface that regex-restricts `recordId` to 24-hex during transition is served via the mapping adapter until Phase 22 sunset gates pass — never silently reformat `ObjectId._id` hex text or truncate UUIDs. `receiptToken` embeds `<recordId>` as a string so both 24-hex and UUID forms round-trip.
  3. Documented drift to fix in Spring implementation: Node `validateIdentity` in `packages/contracts/index.cjs` currently accepts **only** 24-hex (`ObjectId` shape), whereas `job-v1.schema.json` and lock YAML `recordId` pattern accept **both** 24-hex and UUID. Spring boundary validator and Node Phase 22 adapter must align to the dual pattern during cutover (flagged for controller; we do not edit existing contract files in Phase 09 lock scope).
- **Foreign keys ONLY inside the same PostgreSQL schema** (`crossSchemaForeignKeysForbidden: true`, `crossSchemaForeignKeysAllowed: false` per ADR 0009 / ADR 0015). Cross-module references use ID values + transactional outbox/events + reconciliation (Phase 23); never cross-schema FK constraints coupling module migrations.

## 9. C17 (`c` runtime) defer ruling

- **Locked default:** `decision: "defer-c17"`, `c17Enabled: false`, `addedToRuntimeEnum: false`, `status: locked-default-pending-owner-signoff` (in `version-lock-v1.json` `contractLockDecisions.c17Defer` and `info.x-c17-lock`).
- **Exact locked 7 runtimes:** `cpp`, `python`, `java`, `javascript`, `postgresql`, `mysql`, `sysdesign_sim` — **no `c`, no `rust`** anywhere in HTTP `SubmissionRequest`/`GameRunRequest`, `SubmissionRecord.runtimeId`, `protocol-v1.schema.json`, or `job-v1.schema.json`. Verified live: sending `runtimeId: "c"` returns HTTP `400` `UNKNOWN_RUNTIME` (fixture `submissions.c17Runtime.400`).
- Algorithm language/mode pairs without C17 stay **128** (4 algorithm modes × 4 runtimes? Exact source count recorded in `info.x-c17-lock` as 128 without C17 vs 132 if later enabled with manifests `01–04` — see note below on pairing basis).

> Note on the 128 vs 132 pairing figure: `info.x-c17-lock` records the plan's pairing arithmetic (`algorithmPairsWithoutC17: 128`, `algorithmPairsIfEnabledWithManifests01To04: 132`). Live `packages/contracts/index.cjs` `EXECUTION_MODES` has 6 execution modes (`stdin_stdout, function, class_sequence, sql_query, system_design, design_pattern`) and `RUNTIMES` has 7 runtimes; clients must derive actual mode×runtime admissibility from `MODE_RUNTIMES` / `runtimesForMode` in `packages/contracts/index.cjs` rather than assuming a full Cartesian product. The lock's closed `runtimeId` enum is the 7-value set above and is cross-checked byte-equal against `protocol-v1.schema.json`.

- **C17 optional budget:** **`4–6` days** (`budgetDaysMin: 4`, `budgetDaysMax: 6`, `c17BudgetDays` in YAML) counted **at most once** at milestone **`"04"`** (string, before **J3**; program `C17`, ADR item id `J3-C17-pilot-optional-once`, `optional: true`). **Never counted in Phase `16`** (`neverCountedInPhase16: true`). Latest decision deadline: **before J3 (milestone `04`)**.
- **Whole-plan remaining budget totals (`plan.md:252,279–280` basis):**
  - **With C17: `420–673` person-days** = `166–264` (Phases 01–08) + `208–332` (Phases 09–18) + `46–77` (AI tutor deferral scenario). **Without C17: `416–667`** (`420−4=416`, `673−6=667`).
  - These are whole-plan scenario rollups, never added on top of ADR effort items; AI deferral is tracked separately (`370–590` without both C17 and AI per ADR 0018).

## 10. Android SDK levels and version lock summary

### 10.1 SDK levels

| Setting | Locked value | Status & evidence |
| --- | --- | --- |
| `minSdk` | `"26"` (string) | **`status: "provisional-proposal"`** (`android.minSdk.status` and `contractLockDecisions.sdkLevels.minSdkStatus`). `classroomInventoryStatus: "NOT_RUN"` / `surveyStatus: "NOT_RUN"`, `ownerSignOff: "pending"`. Verified technically (native `java.time` without coreLibraryDesugaring, TLS 1.2+, Compose works, built APK `minSdkVersion: '26'`) but **not** locked as final floor until classroom `ro.build.version.sdk` survey and owner sign-off decide whether to keep 26 or raise to `"28"`/`"29"` |
| `targetSdk` | `"36"` (string) | **`targetSdkStatus: "locked-play-policy"`** — locked by Google Play policy requiring API 36+ for new apps and app updates effective **2026-08-31** (official URL `https://support.google.com/googleplay/android-developer/answer/11926878?hl=en` in lock JSON; policy extension deadline `2026-11-01` already past at lock date). Verified in built APK via `aapt2 dump badging` (`targetSdkVersion: '36'`) |
| `compileSdk` / `buildToolsVersion` | `"37"` / `"36.0.0"` | Verified local Android build |
| Compose BOM & dependencies | Compose BOM `2026.09.00`, `activity-compose` `1.12.4` (explicit — not in BOM), `core-ktx` `1.17.0` | BOM `2026.12.00` / `2026.11.01` rejected on this SDK host because Compose 1.13.x AAR metadata requires `compileSdk >= 37.1` (host has `android-37.0`); only adopt after CI installs platform `android-37.1` and re-verifies |
| AGP / Gradle / Kotlin | AGP `9.5.3`, Gradle wrapper `9.6.0` (separate from Spring's `9.9.4`), AGP built-in Kotlin `2.2.10` (`org.jetbrains.kotlin.plugin.compose` `2.2.10`) | **Never apply `org.jetbrains.kotlin.android`** plugin on AGP 9.x built-in Kotlin (`builtInKotlinEnabled: true`, mode explicitly forbids it). Build JDK `24.0.2` (`JAVA_HOME=C:\Program Files\Java\jdk-24`) with `compileOptions` Java 17 |

### 10.2 Spring server lock (exact versions, statuses, digests)

All entries in `packages/contracts/version-lock-v1.json` carry `status` (`VERIFIED_LOCAL_BUILD` = resolved, compiled and/or tested/executed for real in isolated OS temp dirs on Windows 11 host; `VERIFIED_METADATA` = official release/BOM/digest/policy metadata fetched HTTP 200 and cross-checked without running the full runtime workload locally) and **`cleanCiStatus: "NOT_RUN_CI"` / top-level `cleanCiVerificationStatus: "NOT_RUN_CI"`** — **clean GitHub Linux CI execution has NOT been run and is NOT claimed.**

| Component | Locked version | Status / critical notes |
| --- | --- | --- |
| Spring Boot | `4.2.1` | `VERIFIED_LOCAL_BUILD`, OSS EOL `2027-12-31`. Rejected: `3.5.16` (OSS EOL `2026-06-30` already past; defaults Kotlin `1.9.25` / Jackson 2) and `4.0.11` (OSS EOL `2026-12-31`, 4 days after lock date) |
| Spring Framework / Security / Data JDBC | `7.1.1` / `7.2.1` / `4.2.1` | Managed by Boot `4.2.1` BOM; SHA-256 verified for webmvc & security-config jars |
| Embedded Tomcat / HikariCP | `11.0.30` / `7.1.0` | Boot BOM managed |
| Kotlin / KGP & `kotlin("plugin.spring")` | `2.4.21` (coroutines BOM `1.11.0`) | `kotlin-stdlib` resolved `2.4.21` (forced — `jackson-module-kotlin` POM references `2.1.21` provided-scope default, overridden). `kotlin("plugin.spring")` required for all-open on Spring classes |
| `io.spring.dependency-management` plugin | `1.1.7` | Kept with Boot `4.2.1` |
| Gradle wrapper | `9.9.4` (`bin`) | `binZipSha256 = b2e9488498a2495d12f499d55c9a16fc48b1961ef051d384e13276e333de9f9b`, `wrapperJarSha256 = 621008afc4f5d59357fcf06ffa644dd5aade5e091bdc363742710445f73cdaf8` |
| JDK | `25.0.2` Azul Zulu LTS (`C:\Program Files\Zulu\zulu-25`, `JAVA_HOME` pinned explicitly) | Also built OK on `24.0.2` (non-LTS, `C:\Program Files\Java\jdk-24`). PATH default `26.0.1` non-LTS is NOT used. Kotlin harness in this phase compiles on JDK 25 with `jvmTarget = JVM_17` (no toolchain download) |
| Jackson 3 | `3.1.9` (`tools.jackson.core:jackson-databind`, `tools.jackson.core:jackson-core`), `tools.jackson.module:jackson-module-kotlin` **`3.1.9`** explicit, `com.fasterxml.jackson.core:jackson-annotations` **`2.21`** (BOM line `2.21.9` notes in catalog) | `tools.jackson.databind.json.JsonMapper`. **`jackson-module-kotlin` is NOT pulled by `spring-boot-starter-jackson` alone** — must be declared explicitly. Kotlin module jar SHA-256 `0e8ce98affdff145063ab18cb5e8aa5da96bcb77305494390a8397319ad2f554`, databind jar SHA-256 `925583a256e5be730f9b58b86c76f63ab25f26e1a43ff52544de60418653a229` — verified again by hashing runtime harness classpath jars in `mobile-v1.test.mjs` |
| JUnit Jupiter | `6.1.3` | `VERIFIED_LOCAL_BUILD` (Spring Boot 4 / JUnit Platform 6 line) |
| PostgreSQL JDBC | `42.7.15` (`org.postgresql:postgresql`) | SHA-256 `9776fca62dfc84f312d5c1aff9791f6f3cf56d518a8eca4a3a8dca7a95ef8881`. **`prepareThreshold=0`** required behind transaction-pooled PgBouncer |
| Flyway | `12.11.0` (`flyway-core` + `flyway-database-postgresql` **same version** via `spring-boot-starter-flyway`) | `V0001..V0013` under `role_migrator`, `validate-on-migrate` |
| jOOQ | **`3.20.21`** (`nu.studer.jooq` plugin `10.2.1`, `jooq.version` / generator dependency pinned to `3.20.21`) | Official jOOQ OSS `3.20` supports PostgreSQL **17** minimum; BOM-managed `3.21.10` targets PG 18 minimum and warns `Version mismatch` on PG `17.12` (lock records real SHA-256 `9a2480ba778661e613cae6ab2ecf69821d177f608771ea4e9df62a3cd5415d90` for `3.20.21`, not BOM comparator). Plugin default codegen version trap is `3.20.11` — must override `jooqGenerator` classpath and `jooq.version` explicitly |
| Testcontainers | `2.0.5` (`org.testcontainers:testcontainers-postgresql`, `testcontainers-junit-jupiter`) | Class `org.testcontainers.postgresql.PostgreSQLContainer` (new package in Testcontainers 2.x — not legacy `org.testcontainers.containers`) |
| Nimbus JOSE JWT | **`10.11.1`** (`com.nimbusds:nimbus-jose-jwt`) | Overrides Spring Security default `10.9.1`; resource-server starter `org.springframework.boot:spring-boot-starter-security-oauth2-resource-server` `4.2.1` |
| `uuid-creator` | `6.1.1` (`com.github.f4b6a3:uuid-creator`) | SHA-256 `0e14ed193ddf560883946319a154e7d87f2ef309353574b7389034bb2ae2b7ae` (verified in `sha256Artifacts`) |

`version-lock-v1.json` also embeds `libsVersionsTomlReady.versions` for Gradle version-catalog consumers. **One catalog digest audit note:** `phase-09-version-catalog.json` originally listed `sha256Artifacts` entry `'org.jooq:jooq:3.21.10'` (the BOM comparator) alongside locked `jooq.version = 3.20.21`. In `version-lock-v1.json` that entry is corrected to `'org.jooq:jooq:3.20.21'` with the actual `3.20.21` jar SHA-256 fetched from Maven Central above — `sha256Artifacts` keys now consistently match their locked versions.

### 10.3 PostgreSQL HA, pooler and workers

- **PostgreSQL `17.12`** (`server_version_num = "170012"`): image `postgres:17-bookworm` (`postgresAndHa.postgresql.dockerImage`), index digest `sha256:1eff563f6c868b9b433566e9f3cf6e5c79fbd3b95bf70ec7277d376cdbfc50d7` (linux/amd64 manifest `sha256:c7a16500f728a9c09731e772f228ee7a29615585e8019772f05b620522f62d03`). `data_checksums` required **`"on"`**, official image default **`"off"`**: enable on a **fresh** data volume via `POSTGRES_INITDB_ARGS=--data-checksums`. Verified failure mode: passing `-c data-checksums=on` at postgresql.conf/command level makes container exit fatally (`Exited(1)`) because checksums are an initdb-time setting, not a GUC.
- **Patroni `4.1.6`** (`patroni[psycopg3]==4.1.6`, sdist SHA-256 `9389c123e17aff46c5a137a01e1f22c342ae7d4e2282d6ca549a27360ab7e573`) + **etcd DCS `3.5.37`** (`postgresAndHa.etcd.version = "3.5.37"`, `VERIFIED_METADATA`): `4.1.6` locked rather than `5.0.0` (released `2026-12-16`) because Patroni `5.0.0` removes `'*'` fallback in strict synchronous mode and changes `/sync` voter semantics — breaking sync-replica failover assumptions (`RPO=0` Patroni HA failover runtime test is **`NOT_RUN`** on Windows host; requires Linux HA staging gate).
- **PgBouncer `1.26.2`** (`pool_mode = transaction`): source tarball SHA-256 `bc3c7241160cda1648d34a89bea317b2a0be5db0a276b4232b4a880d603956d7` (Windows x64 zip digest also in lock). **Security hard ban:** fixes CVE-2026-145678 through CVE-2026-145687 affecting `<=1.26.1` including `1.25.x`. **Do not use Docker Hub `pgbouncer/pgbouncer:latest` or `:1.25` / `1.25.2`** (official `:latest` pointed to `1.25.2-20260920` with digest `sha256:89f145c1f003340e9b38a37a8734013ec43d931abb9bd7ea739640f2348d4a67` — vulnerable). Build internal image from verified `1.26.2` tarball or pinned package `>=1.26.2`. C build and live pool runtime on this host are **`NOT_RUN`** (`binaryBuildAndPoolRuntimeStatus: "NOT_RUN"`). With `pool_mode=transaction`, JDBC must use `prepareThreshold=0` (and avoid session-scoped prepared statement assumptions / `SET` session state without transaction scope).
- **Go worker toolchain:** Go directive **`"1.26"`**, locked target toolchain version **`"1.26.12"`** (host observed `1.26.5` recorded separately as `hostObservedVersion` — never confused with lock target). Linux amd64 tar SHA-256 `625e6b3f7170876645a980a9c5813c1bba8b3182ba2d06f002b8dcbb599b9f1f`, Windows amd64 zip SHA-256 `9c7ccefaccc9865cc5493fb02f6eddc053d45acbc6e86f30ab6c400613d7fcf4`. Linux `go test -race` and `go-judge` Linux integration status: **`NOT_RUN`** on this Windows host.
- **Python SQL worker:** Python **`"3.12.16"`** with `requiresPython: ">=3.12,<3.13"` (matching `workers/sql/pyproject.toml`), base image `python:3.12-slim-bookworm` (index digest `sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64`, linux/amd64 manifest `sha256:1475c4f5b6bcb7d35e57661d6f5d7429ec4041275633c15f2b49350ac898276d`; that shipped image reports `Python 3.12.16`). **Not** host Python `3.14.2`. Hash-locked install from `workers/sql/requirements.lock` (`--require-hashes`) verified **85 tests, 0 failures** on host venv CPython `3.12.13` and on Linux container CPython `3.12.16` (evidence recorded in `version-lock-v1.json` `workers.python.testResults`); clean CI still `NOT_RUN_CI`.

## 11. Fixture corpus inventory and test oracle independence

`packages/contracts/fixtures/mobile-v1/manifest.json` records SHA-256 of every fixture file computed on LF-normalized UTF-8 bytes. Suite verifies digests before running any assertions.

| File | Cases / contents | Pre-recorded oracle source |
| --- | --- | --- |
| `route-samples.json` | **61** sanitized live HTTP responses (success, `202`, `201`, `200`, `302` root redirect, real 400/401/403/404/409/429 errors; 5 critical route groups + auth/catalog/bookmark/dev/edge + alias samples + live `RATE_LIMITED` 429 captured on `127.0.0.1:0`) | Real Node `createApp` HTTP responses (not decoders); sanitized CSRF/cookies/passwords |
| `boundary-codecs.json` | **43** `BoundaryCodec` DTO cases (int64, `-0.0`, UTF-8 byte max & max+1 multibyte/emoji, `Z` vs `+07:00` instants, locale fallback, closed verdict enum, Pass 1 precedence, unknown optional field, non-object body) + **22** standalone int64 raw-token vectors | Hand-verified spec rules + literal outcomes frozen at generation time (with sanity assertions at freeze time); 22 int64 vectors cross-checked against both Phase 22 clients |
| `problem-summary-cases.json` | **24** `ProblemSummary` cases (TC-09 required rename, optional rename, unknown optional field, 7 single-required deletions, schema-deletion probe, null vs absent, display enum fallback, security enum fail-closed, full wire body tolerance) | Frozen expected literals cross-checked at generation time against Phase 22 `web-legacy` and `client-next` decoders |
| `session-error-cases.json` | **15** `SessionPayload` and `ErrorEnvelope` cases (live guest `user:null`, signed-in, devLocal extra fields, absent `user` rejection, nested permission missing, P3 expiry error envelopes, real 429/401/409 envelopes, missing `requestId` negative) | Frozen literals from real harvested bodies + schema rules; cross-checked with `decodeErrorEnvelopeForClient` |
| `pagination-cases.json` | **17** `parseRevisionPage` cases, tie-break 3-page walk, catalog clamp facts, `serverNow`/`generatedAt` contract facts, `apiJson(-0.0)` byte check | Frozen literals recorded from real `primitives.cjs` + hand-verified spec assertions (`hasMore=false ⇒ nextCursor=null`, tie order) |
| `request-validation-cases.json` | **15** `parseSubmissionRequest` cases (min 8 key, source UTF-8 byte max/over, `'c'`/`'rust'` runtime, unknown key, `input` size/canonicalization) | Frozen real validator outcomes + hand-checked code assertions |
| `p3-idempotency-cases.json` | **8** replay/expiry/admission scenarios with explicit `currentlyLiveOnNode` flags and `contractStage` (`current-live-and-P3` vs `conditional-P3-pending-owner-signoff`) | Pre-recorded decision contract table (§6.2); bodies validated against `ErrorEnvelope` |

During `node --test`, expectations are read from fixture files only — the independent JS validator and Kotlin harness are never called to compute `expected`. Three-way parity (`discoverRouteInventory()` on working tree **and** clean `git archive HEAD` extracted into OS temp, `route-catalog-v1.json`, `codenavi-v1.yaml`) is asserted with 0 issues plus negative mutations (synthetic unmapped route and deleted YAML operation both fail the oracle).

## 12. Foreign working-tree and cross-context alignment deltas (for controller / Phase 10 / 15 / 20 / 22)

Phase 09 created **only** its new allowlisted files and edited **zero** existing tracked files. During lock work the working tree contained foreign uncommitted changes from parallel sessions (`apps/api/src/**` modified, plus untracked Spring server directory and untracked Android directory listed as plain text in the next subsections). Both `route-catalog-v1.test.mjs` (6/6) and the plan Phase 09 QA baseline command (plan.md current line 2802: 46 tests, 46 pass) passed on this working tree and on a clean `git archive HEAD` export, and live route inventory parity also passes on clean `HEAD` extracted via `git archive HEAD`. The deltas below are recorded as alignment findings, **not** silently "fixed" here.

### 12.1 Foreign untracked Spring server tree vs locked versions/modules

Plain-text listing (foreign untracked paths are intentionally not inline-code links because they are not part of clean HEAD at lock time):

```text
Foreign untracked Spring tree findings (read-only audit on 2026-12-28):
- apps/server/gradle/wrapper/gradle-wrapper.properties -> Gradle 8.14.3
    LOCK requires: Gradle 9.9.4 (binZipSha256 pinned in version-lock-v1.json).
- apps/server/build.gradle.kts -> org.springframework.boot version "3.4.5"
    LOCK requires: Spring Boot 4.2.1 (3.5.16 EOL and 4.0.11 near-EOL rejected).
- apps/server/build.gradle.kts -> Kotlin JVM / KGP 2.1.21, Java VERSION_21 / JvmTarget.JVM_21
    LOCK requires: Kotlin 2.4.21 (kotlin("jvm") and kotlin("plugin.spring")), JDK 25.0.2 (JAVA_HOME zulu-25).
    io.spring.dependency-management 1.1.7 already matches lock.
- apps/server/settings.gradle.kts -> includes platform, 10 modules
    (audit, identity, catalog, authoring, submission, judging, game, contest, leaderboard, tutor),
    app, architecture-tests, contract-tests.
    Gap vs 13 PG schemas (ADR 0015): learning and support subprojects are absent, tutor is present.
    Phase 10 must reconcile module subprojects with the 13-schema ownership map and port module allocation
    (x-target-module uses catalog 13-module set including platform/app; tutor table ownership lives under
    learning/support reconciliation in Phase 10 per ADR 0015 section 3).
```

### 12.2 Foreign untracked `apps/android` vs lock

Foreign untracked Android tree already matches the lock closely:
`AGP 9.5.3`, Gradle wrapper `9.6.0`, built-in Kotlin/Compose compiler/serialization plugin `2.2.10` (does not apply `org.jetbrains.kotlin.android` — correct for AGP 9.5), KSP `2.2.10-2.0.2`, `compileSdk = 37`, `minSdk = 26`, `targetSdk = 36`, `buildToolsVersion = "36.0.0"`, Compose BOM `2026.09.00`, `activity-compose:1.12.4`, `core-ktx:1.17.0`, `kotlinx-serialization-json:1.8.1`, Java 17 `compileOptions`. Notes: build JDK must be pinned to `24.0.2` (or re-verified on `25.0.2` before CI lock) rather than default PATH JDK; `minSdk = 26` stays provisional until classroom survey.

### 12.3 Cross-context domain/journey findings (`docs/domain-dictionary-contexts.md`, `docs/architecture-journey-flows.md`)

```text
Cross-context code/contract items cited from domain-dictionary & journey-flow audits (read-only verification):
1. levelId type duality:
   - content/game/campaign.json -> levelId is STRING "1".."99".
   - /game/map HTTP levels[].levelId -> STRING ("41"), and hint RESPONSE levelId -> STRING.
   - /game/hints and /game/runs HTTP DTO -> INTEGER levelId >= 1 (sending map string verbatim = 400 INVALID_PROBLEM_ID, live proven).
   Lock keeps schema types faithful per direction and marks the drift explicitly; Phase 10/15 Spring DTO + adapter
   must not break v1 clients while reconciling mapping. (campaign.json is a content file; per doc-links gate only
   inline-code repo paths that exist in clean checkout are backticked: `content/game/campaign.json`.)
2. jobId vs tasks._id: worker/job-v1 jobId vs Mongo tasks._id — job envelope must carry explicit jobId mapping;
   Spring must not conflate queue task document id with submission recordId (see domain-dictionary §SubmissionRecordReadPort).
3. recordId: Node 24-hex ObjectId string vs target UUIDv7 UUID — cutover mapping table (§8) + dual regex pattern required;
   Node validateIdentity currently 24-hex-only (must widen or route through cutover adapter per policy process).
4. ContestCorePort and GameContext.releaseRun() were ALREADY REMOVED in commit 85e35de (per ADR 0015 / domain audit).
   Phase 20 plan checklist items still mentioning deletion of ContestCorePort / GameContext.releaseRun() are STALE —
   controller must not instruct Phase 20 agents to re-delete non-existent symbols. Similarly Phase 20 checklist mentions
   submission read port cleanup; verify live symbols before editing.
5. SubmissionRecordReadPort: still 7 methods on Node side; Spring target splits into 3 narrow Pick-style read interfaces
   (Phase 10/15 port boundary alignment; do not let controllers receive a 7-method god port).
6. problem-seeder.ts direct updateOne bypasses: 4 direct collection updateOne calls still bypass domain command
   invariants on Node seeder — on Spring replace with Flyway/Git-direct seed or narrow port (Phase 10/15/22).
7. CodeNaviService surface: exposes 17 Mongo collections + 2 in-memory Maps on Node — Spring pure-PostgreSQL target
   replaces all direct collection access with owning-module repositories/ports (ADR 0015).
```

## 13. Verification commands and gates

All verification artifacts/logs of this phase are written only under gitignored plan report paths (plain text, not links, to respect clean-checkout doc-link policy): reports under `plans` directory `261226-1624-codenavi-judge-roadmap/reports/` are not linked from this committed doc. Run commands from repo root:

```sh
# Regenerate (pure deterministic LF) or verify byte-equality after CRLF->LF normalization:
node tests/contracts/build-codenavi-openapi.mjs
node tests/contracts/build-codenavi-openapi.mjs --check

# Contract lock + neighboring contract suites (Kotlin JVM test included, never skipped):
$env:MONGOMS_VERSION='7.0.24'
node --test tests/contracts/mobile-v1.test.mjs tests/contracts/route-catalog-v1.test.mjs tests/contracts/api-evolution-tc22.test.mjs tests/contracts/job-v1-contract.test.mjs

# Baseline API contract/domain test command from plan.md Phase 09 QA row (current line 2802):
$env:MONGOMS_VERSION='7.0.24'
node --test tests/api/openapi-contract.test.ts tests/api/session-csrf.test.ts tests/api/submission-idempotency.test.ts tests/api/game-runs.test.ts tests/api/contest-boundaries.test.ts

# Phase 09 merge-check trio (plan.md line 2819):
node --test tests/api/domain-contract.test.ts tests/api/architecture-layers.test.ts tests/api/openapi-contract.test.ts

# Documentation links / current-layout paths gate (no links to plans/, no dead paths):
node infra/scripts/gates/check-doc-links.mjs docs/api-contract-lock-v1.md docs/README.md

# Folder layout and boundary architecture gates:
node --test tests/infra/folder-layout.test.mjs
node infra/scripts/gates/boundaries.mjs
```

**Kotlin runtime cache and isolation behavior:**
- Harness builds in a fresh OS-temp directory (`mkdtemp` outside repo), never inside `tests/` source tree (no `build/` or `.gradle/` directories pollute git status).
- `GRADLE_USER_HOME` is isolated (`%LOCALAPPDATA%\Temp\opencode\p09-kotlin-ghu`, overridable via `CODENAVI_P09_GRADLE_USER_HOME`); build attempts `--offline --no-daemon` first (seeded cache) and falls back to online Maven Central resolution into the same isolated GHU if a descriptor is missing.
- Runtime distribution (compiled classes + resolved jar classpath list) is published atomically under OS temp `%LOCALAPPDATA%\Temp\opencode\p09-kotlin-dist\<sha256-fingerprint>` keyed by SHA-256 of `Main.kt`, `Models.kt`, Gradle build/settings/properties files and pinned versions. If missing or jar files disappeared, `mobile-v1.test.mjs` rebuilds automatically and then runs. **There is no skip branch for the Kotlin test.**
- `gradle.properties` sets `org.gradle.daemon=false`, `kotlin.compiler.execution.strategy=in-process`; after builds the harness runs `gradle --stop --no-daemon` with the isolated GHU and checks `jps -lv` for lingering Gradle/Kotlin daemons attached to that GHU (asserts zero).
- Live Node probes in tests bind `127.0.0.1:0` (OS-assigned ephemeral port, asserted `!== 8888`); never port `8888`. Tests start no `mongod` and no Docker containers (`MemoryStore` only).

## 14. Remaining `NOT_RUN` / owner-sign-off list (honest handoff boundaries)

- **Clean GitHub Linux CI for locked version catalog:** `NOT_RUN_CI` (all groups: Spring server/JVM, PostgreSQL HA, Android SDK, Go/Python workers). Local Windows verification does not prove clean Linux CI.
- **Owner sign-offs (`pending`):** operations retention P3 default-0/conditional-30d policy + expiry codes (`IDEMPOTENCY_RECEIPT_EXPIRED`, `IDEMPOTENCY_KEY_EXPIRED`, `IDEMPOTENCY_OPERATION_ABANDONED`); Soft/Sketch Android `none-v1` skin axis and optional milestone `11` `4–7`d port; PK ruling and legacy `recordId` cutover adapter mapping; C17 defer (`4–6`d optional once at milestone `04`).
- **Patroni HA `RPO=0` failover and `etcd` quorum failover runtime:** `NOT_RUN` (requires Linux multi-node HA environment). **PgBouncer `1.26.2` C source build and transaction-pool live runtime:** `NOT_RUN` on this host (`VERIFIED_METADATA` only, SHA-256 pinned).
- **Go `1.26.12` toolchain execution & Linux `race`/`go-judge` runtime:** `NOT_RUN` for target toolchain (`go` host `1.26.5` metadata checked; `1.26.12` Linux/Windows archive SHA-256 locked from vendor metadata). Python `3.12.16` **is** verified locally on Linux container (85 tests pass, hash-pinned), but clean CI is still `NOT_RUN_CI`.
- **Classroom Android device SDK survey:** `NOT_RUN` → `minSdk = "26"` remains `"provisional-proposal"` (`targetSdk = "36"` is locked by Play policy).
- **Production alias cohort telemetry for the 5 sunset gates:** `NOT_RUN` → no calendar sunset dates invented; aliases stay mounted and documented with `Deprecation`/`Sunset` requirement pre-removal.
- **Docker Desktop / Linux runner containers and port `8888`:** not started or bound by this phase.
