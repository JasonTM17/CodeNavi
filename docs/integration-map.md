# CodeNavi integration map

The pinned Hydro baseline is `b615eaaa70fdaadf075d11973d20bc61c0d0e3b4`. This map records source-verified interfaces and the code added around them. Runtime confirmation remains separate from source inspection.

## Native submission and CodeNavi adapter

| Boundary | Pinned source | CodeNavi behavior |
|---|---|---|
| Session and domain | `packages/hydrooj/src/service/server.ts` and `service/layers/user.ts` | Native Handler context supplies domain and user; every CodeNavi request checks native permissions |
| API routes | `framework/framework/server.ts` registers Handler classes with `ctx.Route` | `plugins/codenavi-core/src/handlers.ts` registers the v1 namespace |
| Problem identity | `packages/hydrooj/src/model/problem.ts` uses numeric `docId` | Native identities preserved; namespaced immutable revision collection references domain + docId |
| Source and record | `packages/hydrooj/src/model/record.ts` exposes `coll`, ObjectId `_id`, code/lang/pid/uid/status | Native `record` collection remains canonical; namespaced fields capture immutable revision and attempts |
| Queue | `packages/hydrooj/src/model/task.ts` exposes `coll` and `consume`; claim uses findOneAndDelete | Same collection and consumer, `type:codenavi`, deterministic per-generation queue IDs |
| Worker | `packages/hydrojudge/src/task.ts` and `src/interface.ts` define native judge/sandbox interfaces | Dedicated algorithm executor adapter; no second application scheduler |
| Finalize | Native `JudgeResultCallbackContext.end` updates by rid and calls increment-based postJudge | CodeNavi CAS checks domain/record/attempt/generation/hashed lease/expiry/sequence before one terminal result |
| Progress | Native status and counters have increment semantics | CodeNavi reads authoritative native records for solved state; Run excluded; ACM contest standings use the replay-safe projection in `contest-projection.md` |
| Custom Run | Native `STATUS_IGNORED` and zero-score pretest records | Algorithm input is snapshotted and digest-bound; completion is ungraded and owner/staff output is bounded |
| Bookmark | `ProblemModel.setStar` / native document status | Reused directly |
| Study plans/editorial/discussion/contests | Native TrainingModel, SolutionModel, DiscussionModel, ContestModel and routes | Study/editorial/discussion compatibility needs runtime acceptance; CodeNavi contests use their own immutable contest metadata and record-derived projection |

## Why direct native collection insertion

`RecordModel.add(...,false)` still broadcasts the full newly created record through `record/change`. The pinned native `RecordMainConnectionHandler` has a `noTemplate` path that can forward whole records, and native record detail can carry arbitrary extension fields. A code-containing broadcast cannot be repaired after exposure.

The addon therefore creates the same native record shape through the public `RecordModel.coll` collection, under a durable operation reservation, and does not broadcast full private records. CodeNavi UI polls an explicit public projection. All record data still lives in Hydro's native record collection, with native IDs/status constants. This narrow adapter avoids a core patch while preserving one source of authority. If the native record insertion shape changes upstream, its source-map compatibility tests and Mongo integration must be rerun.

The operation reservation has a unique domain/user/action/key. A pending record snapshot makes a crash between reservation and record insertion recoverable. Once materialized, the temporary snapshot is removed. Queue entries have a deterministic ID per record/generation and are upserted into the native queue; reconciliation restores a queued record after destructive task claim or a failed enqueue. Expired attempts increment generation and have bounded retries.

Abort controllers are keyed by record and attempt. A late worker's cleanup cannot delete the controller for a newer attempt. An explicit unconfirmed-cleanup error preserves `cleanupPending`; both rejudge and queued claims are blocked while that marker remains. Durable remote cleanup reconciliation, including a lost worker that cannot acknowledge cleanup, is still a production gate.

The current capability registry is process-local. The supported topology co-locates the Hydro API and trusted task dispatcher (`codenavi-core.worker=true`); the native sandbox and SQL engines remain remote isolated execution services. A separate web/dispatcher deployment requires a shared capability heartbeat registry and author-validation routing before it can accept submissions or publish revisions reliably.

Custom algorithm Run uses the same native record, queue and attempt fences. Its server-derived `runKind`, normalized `customInput`, and input digest survive reservations, retries and rejudge. A separate `customRunVerified` capability is required at admission and dispatch; absence defaults to unavailable. The custom execution envelope has no testcases or expected answers. The context-bound finalizer permits null only for a successful persisted custom Run and maps it to native `STATUS_IGNORED`. All Run scores stay zero, including public-sample checks. A changed-revision rejudge validates the original input before mutating history or the active record. Generic Submit, SQL and author validation remain graded.

## Privacy guards

Actual framework event `handler/create` runs before preparation for both HTTP and WebSocket handlers. The addon guards native `RecordDetailHandler` and `RecordDetailConnectionHandler` for CodeNavi records; use the CodeNavi endpoint instead. It blocks native `ProblemSubmit` and problem-wide legacy POST mutations for managed problems, which would otherwise bypass revision and fencing rules. It strips private extension fields from native full-record listings. Normal Hydro records are unaffected.

Tests check actual upstream handler names, route registration and the event-before-prepare order in the pinned source. These static checks are not a substitute for authenticated HTTP/WebSocket privacy integration tests. No raw lease token is stored on the native record; only a SHA-256 verifier is used for CAS. No hidden payload, expected output, reference source, worker credential or judge diagnostic is included in the public record projection. Custom Run input and bounded output require the existing owner/staff source-read authorization; catalog/history responses contain only ungraded metadata, never those values.

## Publication and compatibility

The private revision manifest is immutable and digest-checked before execution. Publication changes a separate active pointer. A certificate binds the exact content digest to every advertised runtime image digest and executor version. New source or a changed runtime requires new validation. An in-flight record continues to reference its original manifest even if the active pointer changes or the revision is archived.

Publication/archive operations use a per-problem expiring lock and fencing epoch on the active-pointer update. A crashed publisher can leave an inactive published revision, but cannot change an active pointer after losing its lease. Mongo concurrency and crash behavior must still be tested before production certification. Per-request queue depth checks are backpressure, not a globally atomic distributed quota. Native contest stats are intentionally not incremented from the new finalizer because duplicate callbacks/crashes could corrupt native counts. The supported ACM scoreboard instead recomputes from authoritative records through the replay-safe projection documented in ADR 0008.

## Integration evidence and reproducible checks

On 2026-11-27, Node 24.22.3 and TypeScript 6.0.3 were available after the workspace dependency installation. The focused compile below passed against the actual Hydro source with the upstream repository's `strict:false` convention. This does not imply that every upstream workspace build passed.

```sh
node_modules/.bin/tsc --noEmit --target es2022 --lib esnext,DOM \
  --module preserve --moduleResolution bundler --allowImportingTsExtensions \
  --esModuleInterop --skipLibCheck --experimentalDecorators --strict false --ignoreConfig \
  plugins/codenavi-core/index.ts plugins/codenavi-authoring/index.ts
node --test tests/codenavi/platform/*.test.cjs
```

The platform unit suite covers immutable snapshots, signed-zero preservation through snapshot and API wire encoding, literal catalog search, revision cursor pagination, CSRF, DTO redaction, bounded ZIP import, actual upstream route/hook names, safe SQL Run preview, and the service's reservation/fencing/cancel/recovery logic. Custom Run tests cover typed/byte admission bounds, context-only null verdicts, immutable input and idempotency, capability withdrawal, zero scores, private output, cancellation, changed-revision validation and cleanup uncertainty. Author validation tests cover atomic duplicate rejection, acknowledged failure/retry, durable cleanup uncertainty and orphan fencing, and stale-owner cleanup updates. Service unit tests use atomic collection doubles and are labeled accordingly; they are not MongoDB concurrency evidence. The API wire tests exercise the bounded UTF-8 Buffer encoder and verify Hydro's explicit JSON response path in the pinned framework source; they do not claim a live HTTP round trip. The current run count is recorded in the verification report rather than treated as a permanent API property.

```sh
node scripts/codenavi/platform-integration.mjs --mongo
node scripts/codenavi/platform-integration.mjs --http
node scripts/codenavi/platform-integration.mjs --all
```

The Mongo suite uses actual Hydro `RecordModel`, `TaskModel.getFirst`/`consume`, actual Mongo collections/indexes and a trusted callback that never evaluates source. It exercises concurrent reservations, one-writer CAS, source snapshots, cancel/rejudge, reservation/queue-loss recovery and native-record progress. The HTTP suite starts Hydro with an isolated Mongo database and temporary profile, explicitly overriding any inherited `HYDRO_DATA_DIR`, then exercises native login, session CSRF, author permissions, immutable publish, idempotent submission, source ownership, custom Run admission/private detail/cancel/rejudge, signed-zero author GET/export and custom-input Mongo/HTTP fidelity, actual legacy HTTP/WebSocket guards and CodeNavi asset routes. It does not load algorithm or SQL execution plugins and cannot certify contestant isolation. Its custom capability is a trusted-fixture flag for exercising routing and permissions only.

This workspace could not start MongoDB. MongoMemoryServer's default 8.2.1 binary aborted in tcmalloc CPU discovery (`NumPossibleCPUsNoCache: cpus.has_value() false`). The compatible 7.0.24 binary reached `initAndListen` but exited with `open: Operation not permitted`. Running the prepared Mongo suite returned exit 1 at setup; its seven cases did not execute. The eight full HTTP cases, including the added custom Run regressions, remain unexecuted because they require Mongo. These commands must pass on a normal Linux runner before the Mongo/HTTP gates can change status. No permission bypass or alternative fake database was used to declare a runtime pass.

## Upstream source references

- [Plugin exports](https://github.com/hydro-dev/Hydro/blob/b615eaaa70fdaadf075d11973d20bc61c0d0e3b4/packages/hydrooj/src/plugin-api.ts)
- [Native record model](https://github.com/hydro-dev/Hydro/blob/b615eaaa70fdaadf075d11973d20bc61c0d0e3b4/packages/hydrooj/src/model/record.ts)
- [Native task queue](https://github.com/hydro-dev/Hydro/blob/b615eaaa70fdaadf075d11973d20bc61c0d0e3b4/packages/hydrooj/src/model/task.ts)
- [Native record handlers and WebSocket projection](https://github.com/hydro-dev/Hydro/blob/b615eaaa70fdaadf075d11973d20bc61c0d0e3b4/packages/hydrooj/src/handler/record.ts)
- [Framework lifecycle hooks](https://github.com/hydro-dev/Hydro/blob/b615eaaa70fdaadf075d11973d20bc61c0d0e3b4/framework/framework/server.ts)
- [Native judge reporter and postJudge](https://github.com/hydro-dev/Hydro/blob/b615eaaa70fdaadf075d11973d20bc61c0d0e3b4/packages/hydrooj/src/handler/judge.ts)
