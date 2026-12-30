# CodeNavi — Target Architecture

> **Status (2026-12-30, ADR 0020):** this page was written as the *target* before the cutover. The
> `node:http` API tier and the MongoDB system-of-record drawn below describe the sealed Node reference oracle
> in `apps/api` (read-only, not deployed). Production is now the Spring Boot app in `apps/server` on
> PostgreSQL 17 — [backend/README.md](backend/README.md), [ADR 0015](adr/0015-spring-pure-postgresql-modular-monolith.md).

Production-grade evolution of the current standalone monorepo. Priority order: production
foundation → Linux GoJudge certification/performance → SQL live verification/isolation →
scheduler reliability → curriculum/content expansion.

## Target topology

```
Browser (4-pillar UI, VI/EN, dark/light, safe rendering: textContent / SVG NS only)
  │  HTTPS, Secure cookies, CSRF, per-route rate limits, security headers, /readyz
  ▼
API tier (node:http, stateless)
  ├─ AuthService over MongoStore (register/login/logout/password, bootstrap admin)
  ├─ capability consumer via shared registry (heartbeats), not process-local map
  └─ replay-safe projections (contest scoreboard, leaderboard) from finished records
  ▼
Trusted dispatcher + finalizer (may co-locate with API once registry exists)
  ├─ durable queue claim: rid + generation + attemptId + leaseToken + sequence
  ├─ heartbeat lease renewal; late/duplicate callbacks rejected
  ├─ cleanup-confirmed executors; cleanupPending fences block rejudge
  └─ reconciler closes enqueue/reservation gaps after process loss
  ▼
Executor tier (isolated, certified)
  ├─ Algorithm OJ + Design Patterns: GoJudge on dedicated Linux judge host
  │    (cgroup/namespace, no Docker socket for web tier, non-root app),
  │    12-cell algorithm matrix + P04 pattern matrix green, cancellation-safe
  ├─ SQL Sandbox: Python worker driving one-shot postgres:17 / mysql:8.4 containers,
  │    no network, Unix socket on Linux, whole-AST allowlist, read-only role,
  │    watchdog timeout, confirmed slot cleanup
  └─ System Design: deterministic in-process simulator (`codenavi-sysdesign/3`),
       11-check startup self-attestation, versioned capability envelope (ADR 0011),
       public waves (run) vs hidden chaos waves (submit)
  ▼
MongoDB (source of truth): records, revisions, publications, operations, audit,
contests, registrations, clarifications, user profiles, auth sessions
  + indexes incl. codenavi_revision_cursor_v1; /readyz via ping()
```

## Target properties per phase

1. **Production foundation** — env-guarded boot (`CODENAVI_ENV`, mandatory Mongo URL and
   >= 32-char session secret in staging/production, devLocal forbidden), auth slice fully
   gated end-to-end, security headers everywhere, rate limiter with GC, backup/restore
   drill (Mongo + storage + secrets + runtime certificates) into a fresh project with
   ACL/record/revision checks, staging deploy.
2. **Linux GoJudge certification/performance** — isolation + cancellation across all
   12 algorithm cells and the pattern matrix on a Linux host; custom Run certified with
   native runtime evidence (64 KiB input bound, `verdict:null`, no progress/solved effect);
   p50/p99 latency and backpressure (`QUEUE_OVERLOADED`) under load.
3. **SQL live verification/isolation** — real-engine preview acceptance on Linux, escape
   attempts rejected by the AST allowlist, read-only role, single statement, watchdog,
   per-dataset one-shot container with acknowledged cleanup; comparator keeps
   duplicate/NULL/Decimal fidelity; bounded preview projection.
4. **Scheduler reliability** — reconciler + lease fencing proven by kill-process and
   fault-injection drills; cancellation/orphan cleanup end-to-end; idempotency conflicts
   (409) under concurrent same-key submits; rejudge with explicit revision selection;
   replay-safe contest/leaderboard projections incl. freeze and registration cutoff;
   optional split API/dispatcher once capability heartbeats + shared registry + routing
   validation exist; distributed quotas.
5. **Curriculum/content expansion** — authoring pipeline (draft → validate double-reference
   + mutants → certificate → publish under publication lock → archive) used to grow beyond
   the 67 seeded problems; cursor pagination proven on native Mongo beyond 100 revisions;
   bounded single-file ZIP import/export; live ACM contest operations at scale.

## Service-extraction readiness

The topology above is reachable one context at a time rather than as a big-bang rewrite,
because `apps/api` is already a modular monolith (ADR 0009): nine bounded contexts under
`apps/api/src/contexts/`, no context importing another, all cross-context traffic through
interfaces in `platform/contracts/ports.ts`, an import-direction gate inside `npm run check`, and a
doc-reference gate that keeps the published boundary map honest about the tree it describes.
The first eight rows are the original sequence; on 2026-12-23 the owner explicitly approved
`game` at position 9 after `judging`. This records extraction order only, not a deployed split.

| Context | Extraction order (ADR 0009) | Structural blocker today |
|---|---|---|
| identity | 1 | none — sessions are already store-backed |
| audit | 2 | none — append-only, no cross-context reads |
| leaderboard | 3 | none — pure replay of finished records |
| catalog | 4 | none — reads never reach judging state |
| authoring | 5 | revision immutability + publication lock need live proof |
| contest | 6 | scoreboard replay proof at scale (the pre-standalone lifecycle it used to carry is merged and gone, ADR 0009) |
| submission | 7 | idempotency/fencing must be shown independent of judging |
| judging | 8 | shared queue latency bound by the 5 s reconciler; no broker, no per-context datastore |
| game | 9 — owner-approved after judging on 2026-12-23 | campaign/run projection and run-reservation compensation still need service-specific deployment evidence |

Extracting a context is therefore: move the directory into `apps/<name>/`, keep its `http.ts` behind the same
`ApiRouteHandler` shape, replace the injected ports with clients, migrate the collections its row in
[`docs/audit/database-inventory.md`](audit/database-inventory.md) owns (that table is checked against
`DATA_OWNERSHIP` by the gate, so the migration list cannot be stale), and add a deployable. Nothing in
`contexts/` may need to be unwound first — that is the property the gate protects.

That recipe has been rehearsed once, for the hardest context in the table. `apps/api/src/worker.ts`
is judging running as its own process against the same MongoDB: it registers the executors,
heartbeats the shared capability registry and claims by exact route, while an HTTP-only process in the
same test registers nothing, still admits submissions, and lets the other process finish them. The
`dispatcher` service that ran this entrypoint on the `database`/`control` networks with no inbound port
and no session key has since been removed from `infra/docker/compose.yaml`; the production judge tier is
now `go-runner` plus the Python SQL worker (ADR 0016), reached over Spring's internal judging bridge. What an actual extraction still owes — a broker or claim-notify path
instead of the 5 s sweep, per-service datastore ownership, mixed-version rolling-upgrade evidence, and
a live multi-container drill — is listed in the ADR 0009 amendment of 2026-12-08.

## Invariants that must hold in the target

- Learner code never executes in the web process; no Docker socket for web/sandbox tier.
- Every mutation: authenticated session + CSRF + same-origin + rate limit; responses `no-store`.
- Public projections never leak hidden testcases, waves, OCP probes, lease tokens, or raw worker logs.
- Standings are pure replays of authoritative finished submit records (ADR 0008); no counters.
- Executors register with version + sha256 runtime digest + evidenceRef + cancellation safety;
  capability is never enabled by unit tests or browser-supplied data.
- Bounded contexts never import each other, the composition root, or a sibling web feature;
  `npm run check` fails the build on such an edge, and a documented exemption that stops
  matching a real edge is reported as stale.
- Current auth foundation is R1-verified locally; full production identity and R2/R3 release evidence remain separate gates.
