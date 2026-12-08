# Queue Reliability and Scheduler-Overhead Benchmark

Date: 2026-12-07
Scope: local scheduler/admission slice over a single MongoDB deployment. This is **not** GoJudge,
language-runtime, sandbox, production deployment, high-throughput distributed-queue, or
strict quorum-fencing certification.

## Implemented behavior

- Queue claiming now passes `sort: { priority: 1, createdAt: 1 }` through the store
  abstraction. Because Run tasks use priority `-20` and Submit tasks use `0`, queued Runs
  are claimed before queued Submits; equal priorities remain FIFO by creation time.
- `MemoryCollection.findOneAndUpdate` implements the same optional multi-key sort contract
  as the MongoDB driver path, using the store's existing value comparator.
- New submission admission uses the singleton store-backed lease lock
  `codenavi.admission.locks/admission:global`. The lock owner is a random UUID, the lease is
  10 seconds with renewal every 2 seconds while the critical section is active, waiters fail
  closed after 15 seconds, and release is owner-scoped. The lock covers operation recheck,
  active/pending quota counting, owner fencing immediately before insert, and creation of
  the durable pending-operation snapshot. This removes process-local quota reservation
  counters; active records plus durable unmaterialized operation snapshots are counted
  together. Pending snapshots and newly active records may overlap briefly during
  materialization, so near-cap rejection is intentionally conservative.
- Operation materialization after lock release is replay-safe: record and queue upserts use
  deterministic ids plus duplicate-key tolerance, so concurrent same-key replays across
  independent service instances converge to one record and one queue entry.
- Per-user active submission admission is bounded by `maxPendingPerUser` (default `10`).
  The HTTP app can override it with `CODENAVI_MAX_PENDING_PER_USER`; invalid values fail
  startup. Global `maxPending` remains in force.
- Queue worker sizing and lease configuration can be bounded at startup with
  `CODENAVI_JUDGE_CONCURRENCY` (1–8) and `CODENAVI_LEASE_MS` (10000–120000 ms).

## Correctness evidence

Focused evidence in this working tree:

- `tests/backend/service.test.ts`
  - MemoryStore sorted `findOneAndUpdate` chooses priority first, then oldest `createdAt`.
  - `drainQueue()` passes the exact priority/FIFO sort to the store claim operation.
  - Six concurrent distinct same-user submissions with quota `2` produce exactly two
    records/tasks and four `USER_QUEUE_QUOTA_EXCEEDED` rejections.
  - Independent `CodeNaviService` instances sharing one store cannot bypass per-user quota.
  - Independent instances replaying the same idempotency key converge to one materialized
    record/task/operation.
  - Expiring lock takeover, critical-section failure release, and `ADMISSION_LOCK_LOST`
    fencing regressions pass.
  - Existing concurrent same-idempotency-key and changed-body conflict regressions remain green.
- `tests/backend/lifecycle.integration.ts` against MongoMemoryServer 7.0.24
  - two concurrent atomic claims never return the same task;
  - the priority `-20` task is claimed ahead of older priority `0` tasks.

## Scheduler-overhead benchmark

Command shape:

```sh
npm run bench:queue -- --store=mongo --samples=32 --concurrencies=1,2,4 --executor-delay-ms=1
```

The benchmark uses a trusted no-op executor fixture and measures only queue,
dispatch, fencing, persistence, and finalization overhead. It does not measure real compile
or runtime performance.

Observed local results, MongoMemoryServer 7.0.24, 32 submissions, 8 logical users,
1 ms trusted executor delay:

| Concurrency | Wall time | Throughput | End-to-end p50 | p95 | p99 | Max |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 1410.97 ms | 22.68/s | 1008.79 ms | 1360.78 ms | 1392.81 ms | 1392.81 ms |
| 2 | 553.23 ms | 57.84/s | 533.96 ms | 534.40 ms | 534.59 ms | 534.59 ms |
| 4 | 739.95 ms | 43.25/s | 715.52 ms | 716.36 ms | 737.02 ms | 737.02 ms |

Latency is measured from just before the admitted `submit()` call until the terminal record
is first observed, so it includes admission waiting. These are single-machine development
numbers, not capacity targets; small-sample p99 values are indicative only. The flattened
concurrency-4 result is expected evidence of the current globally serialized admission
lock, not executor saturation.

## Boundaries and remaining gaps

- Admission coordination is now store-backed rather than process-local, but it is a coarse
  global lease lock. It is not a strict pause-proof quorum protocol or a high-throughput
  sharded quota/ledger; client-clock skew and a tiny post-fencing write window remain
  theoretical lease-lock residuals.
- Quota accounting still uses active persisted records plus durable pending operations, not
  a separate transactional distributed ledger. High-throughput multi-process admission needs
  a sharded ledger or admission service.
- Executor routing is exact and shared: queue rows carry `capabilityKey`, `executorVersion`,
  and `runtimeDigest` copied from the immutable revision certificate at enqueue time;
  `drainQueue` claims only rows matching a locally registered executor's exact version and
  digest, re-checks at execution, and releases mismatched claims back to `pending`.
  Cross-process admission consults the fresh shared registry (10s lease, 2s heartbeat, TTL
  cleanup) rather than process-local state. Memory and Mongo regressions cover API-instance
  admission through another instance's registration, rejection of expired registrations,
  and non-execution by wrong-version workers. Rows whose exact certified version has no live
  worker remain queued fail-closed; mixed-version rolling upgrades and real multi-process
  deployment drills remain unverified.
- Registry residuals (independent review, MEDIUM): `sharedCapabilityMap` reads at most 1000
  live registration rows per lookup — acceptable for a trusted single-Mongo cluster but a
  silent cap beyond that scale. Mongo TTL physical deletion lags the `expiresAt` filter
  (reads are exact in both stores; only physical deletion timing differs). Pre-upgrade
  `pending` rows without routing fields are backfilled because `reconcile()` re-enqueues
  queued records every 5s and `enqueue` writes routing fields with `$set` on existing rows;
  rows whose record never returns to `queued` stay unclaimed fail-closed.
  Cross-process task pickup has no wake-up propagation: a worker process learns about rows
  enqueued by other processes through a 500ms idle drain self-poll (`IDLE_DRAIN_MS`), so
  multi-process dispatch latency is bounded by that poll rather than the 5ms local drain
  timer; the 5s `reconcile()` sweep remains as the crash-recovery backstop. A unit regression
  proves an idle worker picks up API-enqueued work within a 1.6s window that closes before
  any reconcile sweep can fire.
  `listSharedCapabilities()` is informational only — it advertises live versions without
  binding them to a revision certificate; admission, enqueue, and execution are all exact-match.
- The benchmark's trusted executor does not execute untrusted code. No claim is made about
  GoJudge CPU, memory, sandbox, compile-time, or language-runtime throughput.
- A Mongo worker-process-kill drill now proves logical lease-expiry recovery: the killed
  generation is requeued, its orphaned claimed queue row is removed, and a replacement
  trusted executor completes the record once. This does **not** prove physical guest-process
  cleanup. A dev-local Windows regression now proves that abort waits for direct parent and grandchild PID termination before releasing the attempt and before the service clears cleanupPending, but this unsandboxed fixture is not Linux/GoJudge production cleanup evidence; cgroup/guest acknowledgement remains a separate blocker.
