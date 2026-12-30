# CodeNavi — Current Architecture (as implemented in this workspace)

> **Status (2026-12-30, ADR 0020):** this page documents the **sealed Node reference oracle** in `apps/api`.
> That tree is **read-only and not deployed**: the production backend is Spring Boot in `apps/server`
> ([ADR 0015](adr/0015-spring-pure-postgresql-modular-monolith.md), [docs/backend/](backend/README.md)).
> It is frozen at `6c1c4050f` and may be executed only by allowlisted oracle consumers (`tests/api/`,
> `infra/release/`, `tests/infra/`); `legacy-api-sealed` in `npm run check` enforces both facts.
> See `apps/api/SEALED.md`.

Standalone full-stack monorepo: the sealed Node.js 24 native TypeScript reference oracle (`node:http`, no web
framework), modular ESM frontend, Python SQL worker, 67 seeded problems. The intended
trust boundary is that untrusted execution never runs in the web process; certified
production isolation for algorithm/SQL/pattern execution is still incomplete.

## Runtime topology of the sealed reference (today, not deployed)

```
Browser (apps/web/ ESM: main.mjs, components/system-design/ incl. verdict.mjs, components/pattern-studio/ via facade, features/auth/auth-view.mjs)
  │  HTTP + cookie session (codenavi_sid, HttpOnly, SameSite=Lax, Secure in prod)
  ▼
apps/api/src/app.ts  createApp(): composition root & graceful lifecycle over node:http
  ├─ transport/middleware/  → telemetry (inflight, Prometheus, NDJSON log), error-handler (500 boundary),
  │                           security-headers (OWASP + X-Request-Id), session (codenavi_sid + rate limit),
  │                           auth-guard (view + POST sign-in), csrf-guard (same-origin + X-CodeNavi-CSRF)
  ├─ transport/controllers/ → system-controller (/, /healthz|/system/health, /readyz|/system/ready, fail-closed /metrics|/system/metrics)
  │                           static-controller (/codenavi/src/*, /codenavi/assets/* traversal guard, SPA fallback)
  ├─ transport/router/      → http-pipeline.ts (edge composition) & api-router.ts (API middleware + /openapi.json + /system/routes + 9 context handlers)
  ├─ transport/routes/      → typed domain-grouped route catalog (*.routes.ts) served live at GET /codenavi/api/v1/system/routes
  ├─ transport/openapi/     → OpenAPI 3.1.0 contract (via thin transport/openapi.ts facade)
  ├─ graceful shutdown      → draining=true (503 SHUTTING_DOWN), closeIdleConnections(), bounded in-flight wait
  └─ /auth/register|login|logout|password/change → AuthService (R1 local)
  ▼
CodeNaviService (application/codenavi-service.ts — composition root, thin delegation only)
  ├─ contexts/: nine bounded contexts; app.ts + application/ wire HTTP adapters and ports
  ├─ shared Mongo-backed capability registry: codenavi.executor.capabilities (+ local Map mirror)
  ├─ in-process worker: drainQueue() atomically claims tasks by priority then FIFO (concurrency 1–8) + 5 s reconcile()
  ├─ lease/heartbeat fencing: generation, attemptId, leaseHash/leaseUntil, sequence
  ├─ finalizer: fences wrong attempt / expired lease / stale sequence; cleanupPending blocks rejudge
  ├─ admission: two-tier Mongo-backed lease locks (admission:user -> admission:global) isolate user quota/replay from global cap; jittered backoff + ownership fencing
  └─ idempotency operations: unique (domain,uid,purpose,keyHash), fingerprint, recovery
  ▼
Store (platform/store.ts facade over platform/store/{types,query,memory-store,mongo-store}.ts): MemoryStore (dev) | MongoStore (prod)
  └─ collections: problems, bookmarks, records, record.histories, tasks(queue), codenavi.revisions,
     codenavi.publications, codenavi.operations, codenavi.admission.locks, codenavi.audit, codenavi.contests,
     codenavi.contest.registrations, codenavi.contest.clarifications, codenavi.user.profiles,
     codenavi.auth.users, codenavi.auth.sessions, codenavi.auth.counters, codenavi.auth.resets,
     codenavi.auth.emailtokens, codenavi.auth.externals, codenavi.auth.oidcstates,
     codenavi.game.runs, codenavi.game.hintunlocks, codenavi.executor.capabilities
     (+ codenavi.ratelimits, opened by the HTTP edge rather than a context)
  ▼
Executors (registered at start(), all must be verified + cancellationSafe + sha256 digest + evidenceRef)
  ├─ algorithm / design-pattern → intended GoJudge sandbox (Linux host; currently BLOCKED/fail-closed)
  │    executors/algorithm/{executor,case-plan,registration,gojudge-client,dev-local-sandbox,executor-attestation,sandbox-contract}.ts
  ├─ sql_query → Python worker, one-shot postgres:17 / mysql:8.4 container per dataset
  │    executors/sql/{executor,certificate,protocol-adapter}.ts
  └─ system_design → in-process deterministic simulator, version codenavi-sysdesign/3 (11-check self-attestation at startup)
       executors/sysdesign/{executor,startup-attestation}.ts
```

Design Pattern's sandbox ports (local process and GoJudge), preview sanitizer and sandbox error types live in
`packages/judge-patterns/src/{local-port,gojudge-client,preview,sandbox-errors}.ts`; System Design's deterministic
simulation primitives live in `packages/judge-sysdesign/src/simulation-primitives.ts`. Shared judge evidence identity
helpers live in `apps/api/src/platform/execution/evidence-identity.ts`.

### Process roles (today)

One codebase and one image serve three roles, chosen by `CODENAVI_ROLE`. `all` is the default and is
what has always run; `http` + `worker` is the same code split across two processes, proven end to end
by `tests/api/role-split.integration.ts`.

```mermaid
flowchart LR
  GW[gateway] -->|HTTP| HTTP["role=http · sealed oracle apps/api/src/main.ts"]
  HTTP --> SVC1[CodeNaviService<br/>judgeRoster: false]
  W["role=worker · sealed oracle apps/api/src/worker.ts"] --> SVC2[CodeNaviService<br/>worker: true]
  SVC1 -->|"admits on shared capability"| REG[(codenavi.executor.capabilities<br/>heartbeat + TTL)]
  SVC1 -->|enqueue lease-checked work| Q[(judge queue)]
  SVC2 -->|"register + heartbeat"| REG
  SVC2 -->|"claim on exact route"| Q
  SVC2 --> EXEC[executors]
```

| Role | Inbound port | Session secret | Registers executors | Claims queue work | Seeds catalog |
| --- | --- | --- | --- | --- | --- |
| `all` | yes | required | yes | yes | yes (dev) |
| `http` | yes | required | no | no | yes, certified from the registry |
| `worker` | none | never read | yes | yes | no |

The single composition seam is `bootstrap/config/runtime-config.ts` (env → role), `bootstrap/judge/judge-runtime.ts`
(one executor roster, drainable) and the shared registry the admission path already trusts. The judging
tier carries no port and no signing key, which is the privilege difference that makes the future
extraction worth doing.

## Module topology of the sealed reference (today)

The sealed reference is a modular monolith: one API process that runs as a single role by default and as
two roles when the split is exercised, organised so each capability is a separable unit. See
`docs/adr/0009-modular-monolith-service-boundaries.md` for the rules and the extraction order. The
production backend is the Spring Boot app in `apps/server` (10 modules + shared kernel), where the same
separation is enforced by its own ArchUnit suite (ADR 0015).

```mermaid
graph LR
    subgraph deploy["Deployable units"]
        WEB["apps/web — ESM SPA"]
        SRV["apps/server — Spring Boot (production backend)"]
        SQL["workers/sql — Python"]
    end
    subgraph oracle["Sealed reference oracle — read-only, not deployed"]
        API["apps/api — node:http (role=all|http)"]
        DISP["apps/api — judging only, no port (role=worker: src/worker.ts)"]
    end
    subgraph api["apps/api/src"]
        EDGE["main.ts / worker.ts / app.ts"]
        APP["application/ — composition root"]
        TR["transport/ — ApiContext"]
        BOOT["bootstrap/ — runtime config, judge roster, dev seeding"]
        CTX["contexts/ — identity, catalog, authoring, submission, judging, leaderboard, contest, game, audit"]
        EXE["executors/<track>/ (algorithm, pattern, sql, sysdesign)"]
        KER["platform/ + domain/"]
    end
    PKG["packages/ — contracts, judge-algorithm, judge-patterns, judge-sysdesign"]
    CONTENT["content/problems — manifests only"]

    WEB -- "HTTP + cookie session" --> SRV
    SRV --> SQL
    SRV --> PKG
    API --> SQL
    DISP --> SQL
    EDGE --> APP
    EDGE --> TR
    BOOT --> APP
    APP --> CTX
    APP --> EXE
    TR --> APP
    CTX -- "http.ts / controller/ only" --> TR
    CTX -- "ports" --> KER
    EXE --> KER
    CTX --> PKG
    EXE --> PKG
    CONTENT --> APP
```

Each of the nine contexts separates `controller/` (HTTP adapter), `dto/` (request/response mapping),
`service/` (use cases and rules) and `repository/` (collection construction and persistence). Within
`contexts/identity/controller/`, routes are split into `auth-controller.ts`, `oidc-controller.ts`, and
`admin-user-controller.ts` behind the thin `identity-controller.ts` dispatcher. Audit has
a read-only `GET /admin/audit` (`GET /admin/audit/logs`) controller; its write path remains append-only. Each context root exposes
only `http.ts`, a thin re-export façade of `controller/`; services, DTOs and repositories are imported
from their layered modules directly. `application/codenavi-service.ts` is the
composition root: it wires repositories and ports, including the submission-owned
`SubmissionRecordStore` adapter behind judging's narrow `JudgingRecordStore` interface; judging never
receives raw record or operation collections. Contest, game and leaderboard consume purpose-specific
read ports (`SubmissionRecordReadPort`, `ProblemReadPort`) whose named query methods and schema filters
live in the owning submission/catalog repositories; game also receives the narrow
`SubmissionAdmissionReadPort` for admission evidence (record id and quota unit ref), and the contexts
never receive raw `records`, `problems` or `codenavi.operations` collections. Staff rejudge
authorization is enforced inside the submission use case through an explicit `RejudgeActor`
capability (a bare uid is rejected), and shared typed errors in
`platform/contracts/errors.ts` wrap the domain `CodeNaviError` so every context keeps one error contract.
`platform/store.ts` is a façade over the partitioned `platform/store/` kernel
(`types`/`query`/`memory-store`/`mongo-store`), and the judge adapters are partitioned by track under
`apps/api/src/executors/{algorithm,pattern,sql,sysdesign}/executor.ts`; the root `*-executor.ts`
files are thin compatibility facades, and focused modules sit beside their track executor
(`algorithm/{case-plan,registration,gojudge-client,dev-local-sandbox,executor-attestation,sandbox-contract}.ts`,
`sql/{certificate,protocol-adapter}.ts`, `sysdesign/startup-attestation.ts`) while preserving public
exports. The LeetCode-inspired layer map is published in `docs/infrastructure-map.md` (ADR 0012).

`npm run check` runs two enforcement scripts. `infra/scripts/gates/boundaries.mjs` fails the build on any
arrow in that graph that ADR 0009 forbids — cross-context imports, contexts reaching the composition
root, libraries depending on a deployable unit, or the SPA importing server source — and on three more
things the graph cannot see: a module under `apps/api/src` that no production entrypoint reaches, a
collection opened by a second context, and a published table (the ADR rule list or the datastore inventory)
that no longer matches the inventory it documents. The exemption inventory is currently empty;
any future exception must declare its rationale and removal condition.
`infra/scripts/gates/check-doc-links.mjs` then fails the build when any shipped document links to a file
that is not there or names a path under the current taxonomy that does not exist; dated records are
exempt only when they declare `<!-- layout: historical -->`, so documentation cannot drift into
describing a layout the code no longer has.

The browser app uses route-level `apps/web/src/features/` views plus shared sibling layers:
`core/` (layered infrastructure: `state/`, `i18n/`, `ui/`, `http/`, `interactions/`), `components/` (shared UI) and `domain/` (pure client
rules). Web feature names are UI slices, not a claimed one-to-one name mapping with API bounded
contexts. System Design separates pure catalog/diagnosis/label/topology rules under
`apps/web/src/domain/sysdesign/`, behind the `domain/sysdesign.mjs` import facade, from the server
engine in `packages/judge-sysdesign/src/`.

The shared kernel is partitioned by concern: `platform/contracts/` (errors and cross-context ports),
`platform/execution/` (execution-spec, grading-ids, evidence-identity), `platform/http/` (request, response, rate-limit),
`platform/messaging/` (SMTP), `platform/observability/` (routing, logger, metrics, index) and the
`platform/store.ts` facade over `platform/store/` (`types.ts` Cursor/Collection/Store contracts,
`query.ts` pure MemoryStore filter/projection helpers including catalog tag matching, `memory-store.ts`
dev/test implementation and `mongo-store.ts` production driver + catalog aggregation). Consumers and
tests keep importing `platform/store.ts`, while each implementation has a single, reviewable home.
Pure domain rules keep a stable `domain/validation.cjs` facade over
`domain/validation/{primitives,manifest,projection,lifecycle}.cjs`. TypeScript reaches the rule
modules through the typed `domain/bridge.ts`, whose `.d.cts` contracts declare `fail` as `never`
and are parity-checked by `tests/api/domain-contract.test.ts`; every tsconfig sets `strict: true`
and `npm run check` enforces it ([ADR 0014](adr/0014-typed-domain-facade-and-strict-types.md)).
Startup concerns live under
`bootstrap/{config,content,judge}/`; the HTTP contract router lives in `transport/api-context.ts` and
`transport/openapi.ts` is a thin facade over per-domain modules in `transport/openapi/`. See ADR 0009's folder-partition amendments, ADR 0011 for the System Design
engine capability envelope (version `codenavi-sysdesign/3`) and ADR 0012 for the full folder map.

Styles follow the same ownership rule: `apps/web/src/styles/design-system/` separates primitive
tokens, themes, base/accessibility, shared components, feature rules and responsive rules. The four
legacy stylesheet URLs are ordered `@import` façades; their exact cascade and component-addition
contract are documented in [`docs/design-system.md`](design-system.md) and pinned by
`tests/e2e/design-system.test.mjs`. The suite also guards token ownership/reference integrity,
light/dark and Soft/Sketch parity, WCAG AA contrast pairs, no inline `<style>`, no outline resets,
no `!important` outside `base.css`, disabled/focus-visible coverage and the styled token-scoped skip
link.

## Key current properties

- **Single-process layout (sealed reference)**: HTTP API + author validation + trusted queue dispatcher
  co-located (`worker=true`) by default. Executor execution still uses a local roster, while
  admission and certification read the store-backed `codenavi.executor.capabilities` registry;
  the split-process rehearsal uses that shared registry. This is local/cross-process evidence,
  not a live multi-container production certification.
- **Extractable boundaries, gated**: no context imports another context, the composition
  root, or a sibling feature's internals; cross-context calls go through interfaces in
  `platform/contracts/ports.ts` wired by `application/`. Enforced by `npm run check`, in three halves —
  import direction (21 rules), reachability (every module under `apps/api/src` must be
  importable from `app.ts`/`main.ts`/`worker.ts`) and datastore ownership. The reachability half
  now reports zero tracked orphans: the four pre-standalone contest modules it used to name
  (`contest-service.ts`, `project.ts`, `routes.ts`, `types.ts`) are gone, their projection and
  route properties ported onto the wired path as `tests/api/contest-projection.test.ts`, and the
  inventory stays as the mechanism that makes the next such finding written-down before tolerated.
- **Single-owner datastore footprint**: every collection a context opens is declared in `DATA_OWNERSHIP`
  with exactly one owning context — 24 collections today, no second writers — so the migration list for
  giving a context its own database already exists, and it is published as the owner column of
  [`docs/audit/database-inventory.md`](audit/database-inventory.md). `npm run check` fails on an undeclared
  collection, a second writer, a declaration nothing opens, or a doc table that no longer mirrors the
  enforced inventory row for row.
- **Trust boundary**: submit/run reserve an operation + record, enqueue a task; executors
  return only after confirmed cleanup, else `cleanupPending:true` fences the record.
- **Public projections**: run vs submit sanitization strips hidden waves / Phase C OCP
  probes; SQL preview bounded (20 rows / 64 cols / 512 B cell / 64 KiB).
- **Replay-safe standings**: contest scoreboard and practice leaderboard recompute from
  finished `purpose=submit` records — no counters, no `postJudge`.
- **Auth slice R1-verified locally**: DB-backed sessions, register / login / logout /
  password change, CSRF + per-route rate limits, security headers, production env guards,
  bootstrap admin, `/readyz`, `Store.ping()` with upsert-capable `findOneAndUpdate`.
  This is not complete production identity or R2/R3 release evidence.
- **Store abstraction**: `MemoryStore` mirrors Mongo semantics (unique-index enforcement
  with E11000, filter operators, projections, upserts); `MongoStore.catalogQuery` uses an
  aggregation pipeline with `$lookup`/`$facet`.

## Known current limitations

- GoJudge certification is absent locally and SQL Linux isolation is unverified; only trusted fixture/local development evidence exists here.
- Mongo worker-crash logical recovery and dev-local Windows process-tree cancellation now have local fault-injection evidence. Linux/GoJudge physical cleanup and multi-process recovery remain unverified. Priority/FIFO atomic claiming and Mongo-backed admission-lock coordination have local regression evidence only; strict pause-proof quorum fencing and a high-throughput distributed quota ledger remain open.
- Validation orphan claims have no auto-expiry; recovery needs a trusted cleanup-ack workflow.
- Executor capabilities now register in the shared Mongo-backed `codenavi.executor.capabilities` registry with 10s leases, 2s heartbeats, TTL cleanup, and exact `(mode, runtimeId, executorVersion, runtimeDigest)` queue routing; Memory/Mongo regressions cover cross-instance admission, exact-version routing, and expiry fail-closed behavior. Remaining limits: routing metadata is admission/routing evidence only (never a remote executor), submissions whose exact certified version has no live worker wait fail-closed in the queue, a real cross-process Mongo drill proves API/worker OS-process admission, exact execution, SIGKILL expiry fail-closed and restart recovery, cross-process task pickup latency is bounded by a 500ms idle drain self-poll (verified by a regression proving pickup within a 1.6s window before any reconcile sweep fires) with the 5s reconcile sweep remaining as the crash-recovery backstop, and no mixed-version rolling or Linux deployment evidence exists yet.
