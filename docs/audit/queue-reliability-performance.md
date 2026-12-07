# Queue Reliability and Scheduler-Overhead Benchmark

Date: 2026-12-07
Scope: local single-process scheduler/admission slice only. This is **not** GoJudge,
language-runtime, sandbox, production deployment, or distributed-queue certification.

## Implemented behavior

- Queue claiming now passes `sort: { priority: 1, createdAt: 1 }` through the store
  abstraction. Because Run tasks use priority `-20` and Submit tasks use `0`, queued Runs
  are claimed before queued Submits; equal priorities remain FIFO by creation time.
- `MemoryCollection.findOneAndUpdate` implements the same optional multi-key sort contract
  as the MongoDB driver path, using the store's existing value comparator.
- New submission admission is serialized per `(domainId, uid)` so same-key concurrent
  requests replay rather than compete with their own reservation. Distinct users can still
  admit in parallel. Global/per-user capacity is then reserved inside a short process-local
  admission critical section. Active records plus durable unmaterialized
  operation snapshots plus in-flight reservations are counted together; the reservation is
  released once the durable operation snapshot exists. This closes capacity-check,
  crash-recovery, and record-creation races in the supported co-located process. Pending
  snapshots and newly active records may overlap briefly during materialization, so near-cap
  rejection is intentionally conservative.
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
| 1 | 1123.23 ms | 28.49/s | 653.45 ms | 1072.12 ms | 1104.62 ms | 1104.62 ms |
| 2 | 520.81 ms | 61.44/s | 301.21 ms | 518.42 ms | 518.57 ms | 518.57 ms |
| 4 | 305.79 ms | 104.65/s | 198.50 ms | 287.19 ms | 287.22 ms | 287.22 ms |

Latency is measured from just before the admitted `submit()` call until the terminal record
is first observed, so it includes admission waiting. These are single-machine development
numbers, not capacity targets; small-sample p99 values are indicative only.

## Boundaries and remaining gaps

- Admission reservation counters are process-local by design. They are valid only for the
  current supported single-process co-located topology. They are **not** distributed quotas
  and do not satisfy multi-process admission control.
- Quota accounting uses active persisted records, not a separate distributed ledger.
  MongoDB interruption or multi-process deployment still requires a dedicated reliability
  design.
- The benchmark's trusted executor does not execute untrusted code. No claim is made about
  GoJudge CPU, memory, sandbox, compile-time, or language-runtime throughput.
- A Mongo worker-process-kill drill now proves logical lease-expiry recovery: the killed
  generation is requeued, its orphaned claimed queue row is removed, and a replacement
  trusted executor completes the record once. This does **not** prove physical guest-process
  cleanup. A dev-local Windows regression now proves that abort waits for direct parent and grandchild PID termination before releasing the attempt and before the service clears cleanupPending, but this unsandboxed fixture is not Linux/GoJudge production cleanup evidence; cgroup/guest acknowledgement remains a separate blocker.
