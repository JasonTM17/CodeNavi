# CodeNavi — Target Architecture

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
  └─ System Design: deterministic in-process simulator, startup self-attestation,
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

## Invariants that must hold in the target

- Learner code never executes in the web process; no Docker socket for web/sandbox tier.
- Every mutation: authenticated session + CSRF + same-origin + rate limit; responses `no-store`.
- Public projections never leak hidden testcases, waves, OCP probes, lease tokens, or raw worker logs.
- Standings are pure replays of authoritative finished submit records (ADR 0008); no counters.
- Executors register with version + sha256 runtime digest + evidenceRef + cancellation safety;
  capability is never enabled by unit tests or browser-supplied data.
- Current auth foundation is R1-verified locally; full production identity and R2/R3 release evidence remain separate gates.
