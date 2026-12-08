# CodeNavi — Current Architecture (as implemented in this workspace)

Standalone full-stack monorepo: Node.js 24 native TypeScript backend (`node:http`, no web
framework), modular ESM frontend, Python SQL worker, 67 seeded problems. The intended
trust boundary is that untrusted execution never runs in the web process; certified
production isolation for algorithm/SQL/pattern execution is still incomplete.

## Runtime topology (today)

```
Browser (frontend/ ESM: main.mjs, sysdesign-canvas, pattern-studio, auth-view)
  │  HTTP + cookie session (codenavi_sid, HttpOnly, SameSite=Lax, Secure in prod)
  ▼
backend/src/app.ts  createApp(): node:http server
  ├─ /readyz            → store.ping() (503 STORE_NOT_READY on failure)
  ├─ central security headers + request id before routing
  ├─ /codenavi/api/v1/* → handleApi (session, CSRF, same-origin, expiring rate buckets)
  ├─ /auth/register|login|logout|password/change → AuthService (R1 local)
  └─ static frontend    → staticSecurityHeaders() + X-Request-Id on every response
  ▼
CodeNaviService (modules/core/codenavi-service.ts)
  ├─ process-local executor registry: capabilities Map<"mode:runtime", Executor>
  ├─ in-process worker: drainQueue() atomically claims tasks by priority then FIFO (concurrency 1–8) + 5 s reconcile()
  ├─ lease/heartbeat fencing: generation, attemptId, leaseHash/leaseUntil, sequence
  ├─ finalizer: fences wrong attempt / expired lease / stale sequence; cleanupPending blocks rejudge
  ├─ admission: Mongo-backed global lease lock serializes quota checks + durable operation insert
  └─ idempotency operations: unique (domain,uid,purpose,keyHash), fingerprint, recovery
  ▼
Store (repositories/store.ts): MemoryStore (dev) | MongoStore (prod)
  └─ collections: problems, bookmarks, records, tasks(queue), codenavi.revisions,
     codenavi.publications, codenavi.operations, codenavi.admission.locks, codenavi.audit, codenavi.contests,
     codenavi.contest.registrations, codenavi.contest.clarifications, codenavi.user.profiles,
     codenavi.auth.users, codenavi.auth.sessions, codenavi.auth.counters
  ▼
Executors (registered at start(), all must be verified + cancellationSafe + sha256 digest + evidenceRef)
  ├─ algorithm / design-pattern → intended GoJudge sandbox (Linux host; currently BLOCKED/fail-closed)
  ├─ sql_query → Python worker, one-shot postgres:17 / mysql:8.4 container per dataset
  └─ system_design → in-process deterministic simulator (self-attestation at startup)
```

## Key current properties

- **Single-process deployment**: HTTP API + author validation + trusted queue dispatcher
  co-located (`worker=true`). Capabilities are process-local; a split web/dispatcher
  deployment is NOT operational without a shared registry (not built).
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
