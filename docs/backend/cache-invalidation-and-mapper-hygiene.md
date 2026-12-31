# Cache invalidation listener: mapper hygiene, health and reconnect recovery

Covers the `PROF-01` and `PROF-02` acceptance criteria of
`plans/261230-1654-codenavi-v3-enterprise-architecture-hardening-ultra/phase-02-distributed-cache-proxy-rate-limit-jackson-di-retention-reapers.md`.

## PROF-01 — one configured Jackson mapper

Every production `ObjectMapper` now comes from dependency injection (`AppConfiguration#objectMapper`:
`KotlinModule` + `JavaTimeModule`, `WRITE_DATES_AS_TIMESTAMPS` disabled). Raw `ObjectMapper()`
construction is confined to two files and enforced by
`apps/server/architecture-tests/src/test/kotlin/vn/codenavi/architecture/ObjectMapperHygieneTest.kt`:

| Allowed site | Why |
| --- | --- |
| `app/src/main/kotlin/vn/codenavi/app/config/AppConfiguration.kt` | the single Spring bean |
| `platform/src/main/kotlin/vn/codenavi/platform/domain/CanonicalJson.kt` | immutable canonical digest factory |

Consequences:

- `CatalogController` / `ContestController` compute their weak `ETag` with the same mapper that
  serialises the served body instead of a private mapper with different settings.
- `PostgresContestRepository`, `PostgresLeaderboardRepository`, `AdminUserController`,
  `LearningController`, `DeepSeekClient` and `AllowedHostsAuthDomainResolver.parse` receive the bean,
  so JSONB round-trips, request parsing and provider payloads share one date/null policy.
- `CanonicalJson` (audit hash chain, contest ETag, submission idempotency fingerprint) registers
  `KotlinModule` + `JavaTimeModule` with ordered map entries and alphabetic properties. A bare mapper
  rejected any `java.time` value with "Java 8 date/time type not supported by default", so a
  timestamp added to digest metadata would have failed the append/read path.

## PROF-02 — listener observability and reconnect recovery

`CatalogCacheInvalidationBus` keeps the PgBouncer `:6432` guard and the dedicated unpooled
`LISTEN` connection, and adds:

- `health()` plus the `HealthIndicator` bean `cacheInvalidationListenerHealth`, surfaced by
  `/actuator/health` (`UP` with `state=disabled` when the feature is off, `DOWN` while reconnecting).
- Micrometer series `codenavi_cache_listener_connected`,
  `codenavi_cache_listener_reconnects` and `codenavi_cache_listener_notifications` (all inside the
  `codenavi_` prefix allowlist, bounded cardinality).
- Flush-on-reconnect: NOTIFY events published while the session was down cannot be replayed, so
  every successful *re*-connection calls `CatalogService.invalidateAllLocalDetailCache()`
  exactly once before serving notifications. The first attach never flushes.

`apps/server/app/src/test/kotlin/vn/codenavi/app/config/CatalogCacheInvalidationBusReconnectTest.kt`
drives attach → drop → re-attach through the `NotifySessionFactory` seam and asserts the flush count,
health transitions, and notification accounting without a live PostgreSQL.

## Verification

```powershell
cd apps/server
.\gradlew.bat --no-daemon --max-workers=2 test :architecture-tests:test :contract-tests:test
.\gradlew.bat --no-daemon --max-workers=2 :app:integrationTest
```
