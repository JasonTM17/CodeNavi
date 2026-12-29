# `apps/api` — Frozen Legacy Node.js Backend

`apps/api/` is **FROZEN** as of the Spring Boot + PostgreSQL 17 single-backend cutover (`P02` / `OVL-01`).

- **Authoritative runtime:** `apps/server/` (Spring Boot 3.4 / Kotlin / Java 21 / PostgreSQL 17).
- **Root entrypoints:** `package.json` `dev`, `start`, `start:http`, and `start:worker` target `apps/server`.
- **Policy:**
  - **Zero new features** or production route additions in `apps/api/src/`.
  - **No production imports** from `apps/web/`, `apps/server/`, `packages/`, or `workers/` into `apps/api/`.
  - Existing `apps/api/src/main.ts` and `apps/api/src/app.ts` remain runnable strictly for legacy compatibility tests (`tests/api/*.test.ts`, `tests/infra/language-pilot-d8-d9.test.mjs`, and `tests/e2e/browser-check.mjs` in-process harness).
- **Enforcement:** `infra/scripts/gates/boundaries.mjs` (`apiFreezeFindings`) runs on every `npm run check`.
