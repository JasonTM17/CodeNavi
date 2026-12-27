# CodeNavi — Implementation Backlog (dependency-ordered)

Order reflects hard dependencies: production foundation gates everything; executor
certification gates judging; live data-plane verification gates trust claims; scheduler
reliability gates scale; curriculum expansion is last because it multiplies load on all
of the above.

Status vocabulary: VERIFIED / PARTIAL / MISSING / BLOCKED / NOT_APPLICABLE.

## Phase 1 — Production foundation (do first)

| ID | Item | Depends on | Status | Acceptance |
|---|---|---|---|---|
| F1 | Production env guards: `CODENAVI_ENV` allowlist, mandatory `CODENAVI_MONGO_URL`, `CODENAVI_SESSION_SECRET >= 32`, `CODENAVI_DEV_LOCAL` forbidden, valid `PORT` | — | VERIFIED locally at R1 (11-case fail-closed boot matrix) | Process refuses unsafe production boot; tests for each guard |
| F2 | Auth slice completion: `AuthService` (register/login/logout/password change), HttpOnly/SameSite cookies, Secure in production, CSRF, per-route rate limits, bootstrap admin | F1 | VERIFIED locally at R1; not R2/R3 | Full register→login→session→CSRF→mutation flow green against MongoStore; security headers on all responses |
| F3 | Mongo-backed production store: `MongoStore` lifecycle + HTTP integration, index creation incl. `codenavi_revision_cursor_v1`, `ping()` behind `/readyz` | F1 | VERIFIED locally at R1 (lifecycle 12/12 + auth 2/2 + Mongo HTTP 16/16 + readiness 1/1); Linux CI still pending | Repeat on Linux CI |
| F4 | Security hardening: static security headers (CSP, nosniff, DENY, Referrer-Policy, Permissions-Policy), `X-Request-Id`, sliding rate-limiter bucket GC, error-code allowlist | F2 | VERIFIED locally at R1 (universal response-header mechanism plus representative route-class matrix, activity-triggered GC regression, safe error-envelope regression) | Re-audit if response writing bypasses the central server path |
| F5 | Ops: backup/restore drill (Mongo + storage + secrets + runtime certificates), staging deploy, restore into fresh project with ACL/record/revision checks | F3 | PARTIAL (exact-source Windows restore drill now covers counts plus ACL/record/revision/export/history/progress and System Design smoke; Linux/off-host staging and certified algorithm/SQL journey still pending) | Documented drill with evidence |
| F6 | Frontend boot ordering: session established before parallel API calls; `/account` auth view; theme boot externalized | F2 | VERIFIED locally (51/51 Chromium E2E incl. /account desktop+390px) | E2E re-run incl. first-boot race |

## Phase 2 — Linux GoJudge certification & performance

| ID | Item | Depends on | Status | Acceptance |
|---|---|---|---|---|
| G1 | GoJudge sandbox on Linux host: cgroup/namespace isolation for cpp/python/java/javascript across all 12 algorithm cells (`test-algorithm-matrix.sh`) | F1 | BLOCKED (awaiting Linux CI / GoJudge host) | Matrix script green on Linux; isolation probes (no host FS/net leak) |
| G2 | GoJudge-backed Design Pattern execution + `P04_PATTERN_MATRIX` attestation; fail-closed production (requires `GO_JUDGE_URL`) | G1 | BLOCKED (local corpus only: 60 ref AC + 60 run AC + 120 mutants WA) | Pattern matrix green via GoJudge |
| G3 | Cancellation safety: abort → real executor cleanup, `cleanupPending` fence, rejudge blocked until cleanup acknowledged | G1 | PARTIAL (service fences plus Windows dev-local process-tree PID drill; Linux/GoJudge evidence missing) | Fault-injection drill on certified Linux sandbox: cancel/kill mid-run, verify guest/cgroup cleanup + no rejudge |
| G4 | Custom algorithm Run certification (`customRunVerified`, 64 KiB input bound, `verdict:null`, no solved/progress increments) | G1 | BLOCKED (unit/fixture only; never enables production capability) | Native runtime evidence covering custom execution, output isolation, cleanup |
| G5 | Performance: judge latency/memory under load, queue backpressure (`QUEUE_OVERLOADED` at maxPending), concurrency 1–8 tuning | G1, S1 | PARTIAL (trusted no-op scheduler benchmark only; real runtime evidence blocked by G1) | Load test report with p50/p99 under certified executor |

## Phase 3 — SQL live verification & isolation

| ID | Item | Depends on | Status | Acceptance |
|---|---|---|---|---|
| Q1 | Real SQL engine preview acceptance (PostgreSQL 17 / MySQL 8.4 containers, one-shot, no network, Unix socket on Linux) | F1 | BLOCKED for production isolation (real PostgreSQL 17.12/MySQL 8.4.13 functional gates pass on Windows Docker Desktop, but Windows uses default-bridge loopback TCP; Linux path unverified) | Preview acceptance suite on Linux host |
| Q2 | Isolation proof: whole-AST allowlist (sqlglot), read-only role, single statement, watchdog timeout, container cleanup with confirmation | Q1 | PARTIAL (native privilege/write/multi-statement/watchdog/cancel/slot-cleanup gates pass on Windows; network-none/Unix-socket proof blocked with Q1) | Attempted escape queries rejected; slot cleanup acknowledged on Linux |
| Q3 | Comparator fidelity: duplicates, NULL, Decimal, typed cells; bounded preview (20 rows / 64 cols / 512 B cell / 64 KiB) | Q1 | VERIFIED for Windows native comparator semantics (real PostgreSQL/MySQL duplicate/NULL/bigint/decimal/output-limit gates); Linux certification pending | Re-run on Linux; cross-dialect parity |

## Phase 4 — Scheduler & data-plane reliability

| ID | Item | Depends on | Status | Acceptance |
|---|---|---|---|---|
| S1 | Reconciler + lease/heartbeat loop: claim fences, generation/attempt/lease tokens, sequence monotonicity, late-callback rejection | F3 | VERIFIED locally at R1 (Mongo worker-process-kill drill requeues generation, reconciles orphan claimed queue row, completes once); distributed evidence pending | Linux/multi-process repetition |
| S2 | Cancellation & orphan cleanup end-to-end (cancel fences result, executor cleanup, `cleanupPending` handling) | S1, G3 | PARTIAL (real Mongo evidence now covers queued cancellation before claim, running cancellation with cleanup acknowledgement, late-result fencing, and unconfirmed-cleanup rejudge blocking; per-stage production/GoJudge physical matrix remains blocked with G3) | Cancel during each certified lifecycle stage on Linux |
| S3 | Idempotency & operations: unique (domain,user,purpose,keyHash), fingerprint conflict 409, recovery (`SUBMISSION_RECOVERY_PENDING`), rejudge with explicit revision selection | S1 | PARTIAL (concurrent same-key and changed-body regressions green locally; distributed evidence pending) | Concurrent same-key submits; changed-body 409 |
| S4 | Distributed quotas / multi-process dispatcher: capability heartbeats + shared registry + routing validation (single-process co-location is the only supported topology today) | S1 | VERIFIED locally at R1 (real cross-process Mongo drill: API process admits through separate worker OS process heartbeat, worker drain executes exactly, SIGKILL expires registration and admission fails closed, restart recovers); admission remains globally serialized lease lock and no Linux/mixed-version rolling drill exists | Linux/multi-replica repetition, mixed-version rolling drill, sharded quota ledger |
| S4a | Single-process admission fairness: priority/FIFO claiming, global backpressure, per-user active quota | S1, S3 | VERIFIED locally at R1 for co-located process; not a distributed control | Memory and Mongo atomic-claim regressions; concurrent same-user quota regression |
| S5 | Replay-safe projections: contest scoreboard & practice leaderboard recomputed from finished submit records; freeze; registration cutoff; concurrent registration drill | F3 | VERIFIED locally at R1 (real Mongo concurrent same-user/distinct-user registration drill plus deterministic replay/rejudge projection regressions) | Linux/multi-process repetition |
| S6 | Authoring pipeline hardening: draft→validate (double reference + mutants, `validationActive` claim)→publish (certificate + digest + publication lock)→archive; cursor pagination beyond 100 revisions; import/export ZIP bounds | F3, G2 | PARTIAL (cursor pagination and a real Mongo draft→validate→publish→archive pipeline drill are proven locally with trusted fixture executors; certified algorithm/SQL authoring evidence remains blocked with G1/G2) | Linux/certified executor authoring evidence |

## Phase 5 — Curriculum & content expansion (last)

| ID | Item | Depends on | Status | Acceptance |
|---|---|---|---|---|
| C1 | Grow beyond 67 problems (20 algo / 20 SQL / 12 sysdesign / 15 patterns) via authoring pipeline, each with reference ×2 + targeted mutants | S6, G2 | PARTIAL — content bank now 99 problems (32 algo / 32 SQL / 20 sysdesign / 15 patterns), all 99 exposed in the game campaign via ADR 0013; algorithm references/mutants execute under `tests/algorithm/reference-exec.test.ts`, sysdesign/static SQL gates run under `npm run content:certify`; native PostgreSQL/MySQL certification for the 12 added SQL levels and Linux GoJudge algorithm certification remain blocked with G1/Q1 | New validated+published revisions with native engine evidence |
| C2 | Contest operations at scale: clarifications/announcements, freeze UX, archive/rejudge workflow | S5 | VERIFIED locally at R1 (real Mongo live-contest drill: service-level creation/registration, queue-executed ACM scoring with exact penalty math, replay determinism, clarification permission fences, freeze projection split public/manager, archive authorization); freeze browser UX, multi-problem aggregation beyond unit coverage, create-time freeze validation, freeze timestamp transitions in real time, and large-scale/live-duration evidence remain open (the drill advances the freeze timestamp directly instead of waiting minutes) | Large-scale multi-problem live drill incl. freeze UX |
| C3 | Localization & UX polish (VI/EN, dark/light, canvas/stepper) | F6 | PARTIAL (E2E 51/51 locally) | E2E on Linux CI |

## Explicitly out of scope / not applicable now

- Hydro-native `postJudge` bridge or counter-based scoreboards — NOT_APPLICABLE (replay-safe projections replace them, ADR 0008).
- Separate web + dispatcher processes without registry — NOT_APPLICABLE until S4.
- Docker socket for the web/sandbox tier — NOT_APPLICABLE (only the SQL control worker drives one-shot DB containers).
