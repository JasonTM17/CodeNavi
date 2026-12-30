# CodeNavi Infrastructure Map (LeetCode-inspired layering)

> **Status (2026-12-30, ADR 0020):** production is the Spring Boot app in `apps/server` (compose service
> `spring-server`, PostgreSQL 17), which serves `/codenavi/api/v1/**` and the `apps/web` SPA. The `apps/api`
> rows below describe the **sealed reference oracle**: read-only, not deployed, and not importable by runtime
> zones (`apps/api/SEALED.md`, [ADR 0020](adr/0020-legacy-api-sealed-reference.md)).

This document maps the repository folders to the infrastructure layers of a LeetCode-style coding
platform. It is a navigation and ownership contract: every path below exists in the repository and is
checked by `npm run check` (doc links) plus `tests/infra/folder-layout.test.mjs`. See
[ADR 0012](adr/0012-leetcode-inspired-infrastructure-and-folder-topology.md) for the decision record
and [architecture-current.md](architecture-current.md) for the runtime topology.

## Layer → folder map

```mermaid
flowchart TB
    CLIENT["Problem-solving client<br/>apps/web/"]
    EDGE["API edge + product domains<br/>sealed oracle: apps/api/src/{app,main,worker}.ts, transport/, contexts/"]
    KERNEL["Shared kernel<br/>apps/api/src/{platform,domain}/"]
    JUDGE["Judge plane<br/>apps/api/src/executors/{algorithm,pattern,sql,sysdesign}/<br/>workers/sql/ · packages/judge-*"]
    CONTENT["Content bank<br/>content/problems/ · content/game/"]
    DATA["Data plane<br/>sealed oracle: apps/api/src/platform/store/ · MongoDB"]
    OPS["Delivery + operations<br/>infra/docker/{app,gateway,mongo,sandbox,sql}/ · infra/scripts/{gates,certify,content,ops,local}/ · infra/release/ · .github/workflows/"]
    TESTS["Verification<br/>tests/"]

    CLIENT -->|"HTTP + cookie session"| EDGE
    EDGE --> KERNEL
    EDGE --> JUDGE
    EDGE --> DATA
    CONTENT --> EDGE
    JUDGE --> CONTENT
    JUDGE --> KERNEL
    OPS --> CLIENT
    OPS --> EDGE
    OPS --> JUDGE
    TESTS --> CLIENT
    TESTS --> EDGE
    TESTS --> JUDGE
```

| Platform layer (LeetCode reference) | Repository paths | Responsibility | Boundary/gate |
| --- | --- | --- | --- |
| Client / problem workspace | `apps/web/src/main.mjs`, `apps/web/src/features/`, `apps/web/src/components/`, `apps/web/src/domain/`, `apps/web/src/core/{state,i18n,ui,http,interactions}/`, `apps/web/src/styles/` | Router, catalog, workspace, contest, game and studio UI; shared canvas/UML components; pure browser rules; layered browser core; design-system tokens/CSS | `web-http-only`, `web-feature-no-siblings`, `web-shared-leaf`, `web-domain-leaf`, folder-layout web-core layer gate |
| API edge / gateway (sealed oracle) | `apps/api/src/app.ts`, `apps/api/src/main.ts`, `apps/api/src/worker.ts`, `apps/api/src/transport/{middleware,controllers,router,routes,openapi}/`, `apps/api/src/transport/api-context.ts`, `apps/api/src/bootstrap/{config,content,judge}/` | Not deployed: the sealed oracle's Node HTTP server, composable middleware pipeline (telemetry, error boundary, security headers, session, auth/CSRF guards), edge system & static controllers, API/HTTP routers, domain-grouped route catalog (`/system/routes`), role configuration (`all|http|worker`), judge roster, startup seeding. Production serves these paths from `apps/server` | `transport-no-context`, `bootstrap-no-transport`, folder-layout bootstrap/transport contract |
| Product domain services | `apps/api/src/contexts/{identity,audit,leaderboard,catalog,authoring,contest,submission,judging,game}/` | Nine bounded contexts, each with `controller/`, `dto/`, `service/`, `repository/` and exactly one root `http.ts` facade | `context-no-siblings`, `context-no-composition`, layer tests in `tests/api/architecture-layers.test.ts`, context-shape test in `tests/infra/folder-layout.test.mjs` |
| Composition / wiring | `apps/api/src/application/codenavi-service.ts`, `apps/api/src/platform/contracts/ports.ts` | Composition root and cross-context ports; no context imports another | reachability gate + narrow port tests |
| Shared kernel | `apps/api/src/platform/contracts/`, `platform/execution/`, `platform/http/`, `platform/messaging/`, `platform/observability/`, `platform/store.ts` + `platform/store/`, `apps/api/src/domain/` (`validation.cjs` facade -> `domain/validation/`) | Ports/errors/execution helpers, request/response/rate-limit, SMTP mailer, observability, store facade, pure domain rules | `platform-leaf`, `domain-pure`, folder-layout platform/domain validation contract |
| Judge plane | `apps/api/src/executors/algorithm/`, `apps/api/src/executors/pattern/`, `apps/api/src/executors/sql/`, `apps/api/src/executors/sysdesign/`, `packages/judge-algorithm/`, `packages/judge-patterns/`, `packages/judge-sysdesign/`, `workers/sql/` | Track executors, GoJudge/sandbox adapters, pure grading engines, layered out-of-process Python SQL worker (`contracts/`, `grading/`, `execution/`, `transport/`, `certification/`, `cli.py`) | `executor-no-facade`, `worker-headless`, `workers-leaf`, `folder-layout` Python layer gate; root executor files are thin facades |
| Contracts / JSON protocol | `packages/contracts/` | Versioned protocol schema, request parsing, result sanitizers | `packages-no-apps` |
| Data plane (sealed oracle) | `apps/api/src/platform/store.ts` + `apps/api/src/platform/store/`, `apps/api/src/contexts/*/repository/` | `MemoryStore`/`MongoStore` implementation split, one owning context per collection; production data plane is PostgreSQL 17 per module schema | data-ownership gate + `docs/audit/database-inventory.md` parity |
| Problem bank / content | `content/problems/{algorithms,sql,system-design,design-patterns}/`, `content/game/`, `content/README.md` | 67 problem manifests, references/mutants, campaign manifest and topic verdicts; JSON/Markdown data only, never imported by runtime source | content certify, `content-no-runtime-import`, content data-only test in `tests/infra/folder-layout.test.mjs` |
| Delivery / operations | `infra/docker/` (`compose.yaml`, `images.lock.json`, `app/`, `gateway/`, `mongo/`, `sandbox/`, `sql/`), `infra/scripts/{gates,certify,content,ops,local,lib}/`, `infra/release/` (`candidate-dossier.mjs`), `.github/workflows/ci.yml` | Docker Compose (gateway/spring-server/postgres + `--profile judge` sandbox/sql-worker + `--profile polyglot` redis-cache/mongo-projection), service-grouped scripts/Dockerfiles/Caddyfile/entrypoints; purpose-grouped gates/certification/content/ops/local scripts; release-candidate dossier generator; CI jobs | `tests/infra/*`, compose static checks, folder-layout Docker-reference test |
| Verification | `tests/algorithm/`, `tests/api/`, `tests/contracts/`, `tests/e2e/`, `tests/infra/`, `tests/patterns/`, `tests/sql/`, `tests/sysdesign/` | Unit, contract, HTTP/Mongo, SQL, browser and structural gates | `npm test`, `npm run test:e2e`, `npm run test:mongo`, `npm run test:sql` |

## Judge-plane folder contract

```text
apps/api/src/executors/
├── algorithm-executor.ts     # compatibility facade -> algorithm/executor.ts
├── pattern-executor.ts       # compatibility facade -> pattern/executor.ts
├── sql-executor.ts           # compatibility facade -> sql/executor.ts
├── sysdesign-executor.ts     # compatibility facade -> sysdesign/executor.ts
├── algorithm/
│   ├── executor.ts           # compile/check/custom-run orchestration
│   ├── case-plan.ts          # validated case and custom-input preparation
│   ├── registration.ts       # attested/dev-local executor registration
│   ├── gojudge-client.ts     # sandbox transport
│   ├── dev-local-sandbox.ts  # dev/test process sandbox (never production isolation)
│   ├── executor-attestation.ts
│   └── sandbox-contract.ts
├── pattern/executor.ts       # Design Pattern harness adapter
├── sql/executor.ts           # SQL worker adapter (certificate.ts + protocol-adapter.ts)
└── sysdesign/executor.ts     # deterministic simulator adapter (startup-attestation.ts)
```

Rules:

1. One folder per judging track; implementation files live in the folder, not at the executors root.
2. Root `*-executor.ts` files are thin re-export facades so existing bootstrap, route, script and test
   imports stay stable.
3. Shared judge-evidence helpers live in `platform/execution/evidence-identity.ts`; executor tracks
   never import another track's files or root compatibility facade, and a new track must not add
   root-level helper files.
4. `bootstrap/judge/judge-runtime.ts` is the single roster that registers all tracks for both the monolith
   and the headless `worker.ts` role.

## Web client core folder contract

```text
apps/web/src/core/
├── state/state.mjs                 # client store and pollable state helpers
├── i18n/i18n.mjs                   # locale state, shell strings and error messages
├── i18n/strings/game.mjs           # game-owned localized strings
├── ui/dom.mjs, icons.mjs, overlay.mjs, skin.mjs, theme.mjs
├── http/api.mjs, poll.mjs, catalog-cache.mjs  # same-origin API client, polling loop and shared catalog cache
└── interactions/shortcuts.mjs, palette.mjs, tour.mjs
```

No files sit flat at `apps/web/src/core/`. Allowed dependency direction:
`state` ← `i18n` ← `ui` ← `http` ← `interactions`; only `state/` may import client domain
(`apps/web/src/domain/sysdesign/`). `tests/infra/folder-layout.test.mjs` pins the exact file groups,
the root emptiness, every relative import target and the layer direction.

## Backend shared kernel, bootstrap and transport contracts

```text
apps/api/src/platform/                  # shared kernel; root holds only the store.ts facade
├── contracts/errors.ts, ports.ts       # typed error bridge and cross-context ports
├── execution/execution-spec.ts, grading-ids.ts
├── http/request.ts, response.ts, rate-limit.ts
├── messaging/smtp-mailer.ts
├── observability/index.ts, routing.ts, logger.ts, metrics.ts
├── store.ts                            # thin facade -> store/
└── store/types.ts, query.ts, memory-store.ts, mongo-store.ts

apps/api/src/bootstrap/                 # startup concerns; no files at the root
├── config/runtime-config.ts            # one env parser for every role
├── content/campaign-catalog.ts, problem-seeder.ts
└── judge/judge-runtime.ts              # one executor roster + drainable runtime

apps/api/src/transport/                 # HTTP edge protocol; layered into middleware/, controllers/, router/, openapi/
├── api-context.ts                      # thin compatibility facade -> types.ts, middleware/auth-guard.ts, router/api-router.ts
├── types.ts                            # ApiSession, ApiContext, ApiRouterDeps, HttpRequestState, HttpMiddleware contracts
├── middleware/                         # composable single-responsibility middlewares (never import controllers/ or router/)
│   ├── index.ts, compose.ts            # onion-style async middleware composer + barrel
│   ├── telemetry.ts                    # inflight gauge, Prometheus counters/histograms, NDJSON access log, drain hook
│   ├── error-handler.ts                # top-level sanitized 500 JSON boundary + error metrics
│   ├── security-headers.ts             # OWASP headers + HSTS + X-Request-Id
│   ├── session.ts                      # cookie session resolution, guest/dev-local fallback, session-create rate limit
│   ├── auth-guard.ts                   # view permission + signed-in POST guard + public auth allowlist
│   └── csrf-guard.ts                   # same-origin + X-CodeNavi-CSRF validation
├── controllers/                        # non-context edge controllers
│   ├── system-controller.ts            # /, /healthz|/system/health, /readyz|/system/ready (draining & ?strict=1), /metrics|/system/metrics (fail-closed)
│   └── static-controller.ts            # /codenavi/src/*, /codenavi/assets/* (traversal guard), SPA index.html fallback
├── router/                             # pipeline assembly
│   ├── http-pipeline.ts                # composes edge middlewares -> system controller -> API router -> static controller -> 404
│   └── api-router.ts                   # composes API middlewares (view -> OpenAPI -> /system/routes -> auth -> CSRF) -> context route handlers
├── routes/                             # hierarchical domain-grouped API URL catalog (pure data/types, served at /codenavi/api/v1/system/routes)
│   ├── index.ts, types.ts              # API_ROUTE_CATALOG barrel and ApiRouteGroup / ApiRouteEndpoint contracts
│   └── system, identity, catalog, authoring, submission, judging, contest, leaderboard, game, audit (*.routes.ts)
├── openapi.ts                          # thin facade -> openapi/index.ts
└── openapi/                            # contract builders and per-domain path modules
    ├── index.ts, helpers.ts, components.ts, system.ts
    └── identity.ts, audit.ts, judging.ts, leaderboard.ts, catalog.ts,
        submission.ts, contest.ts, authoring.ts, game.ts
```

`apps/api/src/domain/validation.cjs` is a thin public facade over `domain/validation/`:
`primitives.cjs` (errors, bounded JSON/digest, limits, revision cursors, API serialization, same-origin
guard), `manifest.cjs` (manifest/system-design/design-pattern validators), `projection.cjs` (public
problem/record/SQL/result projections and sanitization) and `lifecycle.cjs` (queue claim/fence/finalize
filters, certificates, import paths). The facade preserves the exact 38 exports and order consumed by
contexts, scripts and tests.

Rules enforced by `tests/infra/folder-layout.test.mjs`:

1. `platform/` root contains only `store.ts` and its concern folders; each folder's files are pinned.
2. `bootstrap/` has only `config/`, `content/` and `judge/` purpose folders; no flat bootstrap files.
3. `transport/openapi.ts` stays a thin facade; per-domain path modules are composed by
   `openapi/index.ts` in a stable order and the generated document is byte-identical to the
   previously monolithic builder (pinned by the OpenAPI route-parity test).
4. `platform/contracts/` remains pure (no context/transport/bootstrap imports) under the existing
   `platform-leaf` boundary rule.
5. `domain/validation/` contains only the four concern modules; `domain/validation.cjs` stays a thin
   facade that re-exports them without defining new rule functions.

## Context folder contract

Every bounded context under `apps/api/src/contexts/` has the same shape:

```text
apps/api/src/contexts/<context>/
├── http.ts                    # HTTP route facade -> controller/
├── controller/                # transport adapter (the only layer that may import transport/)
├── dto/                       # request/response mapping and validation
├── service/                   # use cases and context orchestration
└── repository/                # the only layer that opens a datastore collection
```

The context root contains only `http.ts`; there are no legacy service/context root facades. Imports
target the layered modules directly (`service/auth-service.ts`, `service/game-context.ts`, …).
`identity/controller/` splits routes into `auth-controller.ts`, `oidc-controller.ts`, and
`admin-user-controller.ts` behind `identity-controller.ts`, while `cookie.ts` owns the session-cookie helper.
`tests/infra/folder-layout.test.mjs` pins the nine-context set, the single root file `http.ts`, and the
required layer directories, while `tests/api/architecture-layers.test.ts` pins the facade and
repository boundaries.

## SQL worker folder contract

`workers/sql/src/codenavi_sql/` (out-of-process Python judge worker) mirrors the judge-plane layering:

```text
workers/sql/src/codenavi_sql/
├── cli.py                      # process entrypoint: health, serve, integration, janitor
├── contracts/                  # shared leaf: payload.py, protocol.py, codec.py, errors.py
├── grading/comparator.py       # deterministic result comparison
├── execution/                  # policy.py, executor.py, slots.py
│   └── drivers/                # common.py, postgresql.py, mysql.py
├── transport/server.py         # private authenticated HTTP RPC
└── certification/integration.py # native engine gates and 20-problem validation
```

Allowed import direction: `contracts` ← `grading` ← `execution` ← `transport`/`certification` ←
`cli.py`. No modules sit flat at the package root except `cli.py` and `__init__.py`; every
relative and dynamic `codenavi_sql.*` reference resolves inside the package, pinned by
`tests/infra/folder-layout.test.mjs`.

## Docker service asset contract

```text
infra/docker/
├── compose.yaml                # gateway, spring-server, postgres (+judge, +polyglot profiles)
├── images.lock.json            # digest-pinned base images
├── app/                        # Dockerfile.web, web-static-nginx.conf, dispatcher-health.mjs (legacy audit fixture)
├── gateway/Caddyfile           # single edge Caddyfile proxying to spring-server:8080
├── mongo/                      # mongo-entrypoint.sh, mongo-init.js
├── sandbox/                    # Dockerfile.sandbox, sandbox-mount.yaml
└── sql/sql-entrypoint.py
```

Every `dockerfile:`, `COPY infra/docker/...`, container `/app/infra/docker/...` path and host bind
mount in `compose.yaml` is checked against the repository tree by the folder-layout gate, so a moved
container asset cannot silently break a deployment.

## Operations script groups (`infra/scripts/`)

`infra/scripts/` has no flat files: every script lives in a purpose folder, and every `package.json`
script path is checked to resolve.

| Group | Path | Contains |
| --- | --- | --- |
| Gates | `infra/scripts/gates/` | `check.mjs`, `boundaries.mjs`, `check-doc-links.mjs`, `duplication-baseline.mjs`, `test.mjs` |
| Certification | `infra/scripts/certify/` | `certify-common.mjs`, `certify-local-{algorithm,pattern,sql,judges}.mjs`, `merge-sql-evidence.mjs`, `golden-vectors.mjs`, `sysdesign-oracle.mjs` |
| Content pipeline | `infra/scripts/content/` | `content-campaign.mjs`, `content-certify.mjs`, per-track catalog builders under `algorithms/`, `sql/`, `design-patterns/` and the design-pattern `packs/` |
| Operations | `infra/scripts/ops/` | `backup.sh`, `restore.sh`, `restore-acceptance.mjs`, `seed-restore-fixture.mjs`, `ops-data.cjs`, `mongo-integration.mjs`, `benchmark-queue.mjs`, `capabilities.mjs`, `reconcile-checks.mjs`, `reconcile-data.mjs` |
| Local runtime | `infra/scripts/local/` | `prepare-local.mjs`, `compose.sh` |
| Shared helpers | `infra/scripts/lib/` | `command-runner.mjs`, `local-env.mjs`, `restore-fixture.mjs` |

`content/` itself contains only JSON and Markdown data; authoring generators and pattern packs live in
`infra/scripts/content/` and are wired through `npm run content:build:*` / `npm run content:campaign`.
See [`infra/README.md`](../infra/README.md) for the day-to-day commands.

### Release tooling (`infra/release/`, outside the script groups)

`infra/release/` is a sibling of `infra/scripts/`, not a sixth script group.
`tests/infra/folder-layout.test.mjs` pins the **exact** folder and file inventory of
`infra/scripts/` (root entries and per-group file lists), so release tooling that must be added without
editing that gate lives one level up. The only file there today is
`infra/release/candidate-dossier.mjs`, the Phase 08 R1 release-candidate dossier generator: it reads
git state read-only, hashes the lockfile, and derives content counts from the catalogs plus each
referenced per-problem manifest — manifest mode/runtimes are validated against `@codenavi/contracts`
and unique problem/runtime pairs are counted per pillar (shipped `99/128`; C17 candidate `99/132` once
approved). It refuses `releasable: true` unless every gate carries a verified evidence hash
(`--evidence-root`) and every required approver signed after the newest gate run. It never reads
`.env*` or a secret value.

## CI pipeline (`.github/workflows/ci.yml`)

| Job | Runs | Why it is in the infrastructure |
| --- | --- | --- |
| `checks` | `npm ci`, locked Python SQL deps (`workers/sql/requirements.lock`), `npm run build -- --force`, `npm run check`, `npm test`, `npm run test:sql`, `npm run content:certify`, `npm run test:sysdesign:golden` | Static gates, boundaries, unit/API/contract tests and content certification on Linux |
| `browser` | `npm ci`, ensure Chromium, `npm run test:e2e`, upload `artifacts/ui` | Real backend + ESM UI + System Design/Pattern/workspace journeys |
| `mongo` | `npm ci`, `npm run test:mongo` | MongoDB lifecycle, role split, fencing and cross-process integration |

All jobs run on `ubuntu-24.04`, use read-only permissions, pinned Action commit SHAs, no persisted
credentials, and cancel superseded runs. Live GoJudge/Linux sandbox certification and production
deployment remain deliberately outside CI (they require dedicated credentials/hosts and fail-closed
evidence).

## Local operations entry points

| Need | Command / path |
| --- | --- |
| Install + run dev server | `npm install`, `npm run dev` |
| Fast static/contract gates | `npm run check` (`infra/scripts/gates/check.mjs` + `check-doc-links.mjs`) |
| Unit / API verification | `npm test` (`infra/scripts/gates/test.mjs`) |
| SQL worker tests | `npm run test:sql` |
| Mongo lifecycle + process split | `npm run test:mongo`, `npm run test:split` |
| Chromium E2E | `npm run test:e2e` |
| Content + golden evidence | `npm run content:certify`, `npm run test:sysdesign:golden`; authoring builders `npm run content:build:algorithms`, `content:build:sql`, `content:build:patterns` |
| Local compose preparation | `infra/scripts/local/prepare-local.mjs`; runtime layout `infra/docker/compose.yaml` |
| Backup / restore | `infra/scripts/ops/backup.sh` (PG17 `pg_dump -Fc` snapshot, `postgres.dump` + `SHA256SUMS`), `infra/scripts/ops/pg-backup.sh`, `infra/scripts/ops/pg-restore.sh`, `infra/scripts/ops/restore.sh` (isolated `codenavi-restore-*` project), `infra/scripts/ops/restore-acceptance.mjs` |
| Release candidate dossier | `node infra/release/candidate-dossier.mjs` (`--gates`, `--evidence-root`, `--digests`, `--approvers`, `--feature-flags`, `--require-releasable`) |

## LeetCode architecture reference and scope

LeetCode's engineering architecture is commonly described with a static web client, API gateway,
domain services (problem, submission, user, contest), a message/queue and judge dispatcher/worker
tier with isolated sandboxes, object/database storage, and CI/observability around them. CodeNavi's
folder taxonomy mirrors that responsibility split while keeping ADR 0009's modular-monolith
constraints: a single deployable can run as `all`, `http` or `worker`; every context is already a
separation boundary; the judge plane is partitioned by track; and every future extraction has a
published migration list in `docs/audit/database-inventory.md`.
