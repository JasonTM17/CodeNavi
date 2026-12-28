# Database Inventory

Evidence source: `apps/api/src/application/codenavi-service.ts`,
`apps/api/src/contexts/identity/service/auth-service.ts`, and the shared kernel under
`apps/api/src/platform/store.ts` (facade over `apps/api/src/platform/store/types.ts`,
`apps/api/src/platform/store/query.ts`, `apps/api/src/platform/store/memory-store.ts` and
`apps/api/src/platform/store/mongo-store.ts`) in the current working tree. This is an inventory of the standalone monorepo, not stale Hydro docs.

## Store implementations

| Store | Role | Evidence-backed behavior | Limitations |
| --- | --- | --- | --- |
| `MemoryStore` | Development, unit tests, trusted fixture integration | Mongo-like filters/operators, unique-index enforcement with E11000-style errors, projections, upsert-aware `findOneAndUpdate`, aggregation subset, `ping()` | Process-local and non-durable; TTL indexes are enforced deterministically on collection activity for dev/test parity, but there is no background sweeper and MemoryStore remains non-durable/non-production |
| `MongoStore` | Production-target authoritative store | Real MongoDB collections/indexes, `catalogQuery` aggregation, `ping()`; lifecycle integration passes locally | Linux CI certification still pending; Windows exact-source backup/restore drill now has partial ACL/record/revision/export/history/progress evidence, not production/off-host acceptance |

## Authoritative collections

One owning context per collection, enforced by the data-ownership half of `infra/scripts/gates/boundaries.mjs`
against `DATA_OWNERSHIP`; the gate also fails if this table disagrees with that inventory row for row, so
the list an extractor copies from cannot drift from the list the build protects. Extracting a context means
migrating exactly its rows into its own database.

| Collection | Owning context | Purpose | Indexes declared in source |
| --- | --- | --- | --- |
| `problems` | catalog | Problem documents visible through catalog and ownership rules | unique `{domainId:1, docId:1}` |
| `bookmarks` | catalog | Per-user problem bookmarks | unique `{domainId:1, pid:1, uid:1}` |
| `records` | submission | Submission/run records and public/private result projections | `{domainId:1, uid:1, codenavi.createdAt:-1, _id:-1}` (`codenavi_history_cursor_v1`, serves the newest-first history page without a blocking sort; the superseded `domainId_1_uid_1_codenavi.createdAt_-1` is dropped at boot on an upgraded database); `{codenavi.lifecycle:1, codenavi.leaseUntil:1}`; `{domainId:1, codenavi.purpose:1, pid:1, codenavi.createdAt:1}`; `{domainId:1, codenavi.purpose:1, codenavi.lifecycle:1, codenavi.createdAt:1, _id:1}` |
| `record.histories` | submission | Record history/audit projection | unique `{rid:1, codenavi.generation:1}` |
| `tasks` | judging | Trusted judge queue tasks with exact capability routing fields (`capabilityKey`, `executorVersion`, `runtimeDigest`) | `{type:1, status:1, priority:1, createdAt:1}`; `{type:1, status:1, capabilityKey:1, priority:1, createdAt:1}` |
| `codenavi.revisions` | authoring | Immutable problem revisions and validation state | `codenavi_revision_cursor_v1` `{domainId:1, problemId:1, createdAt:-1, _id:-1}` (simple collation; superseded prefix `domainId_1_problemId_1_createdAt_-1` is dropped at boot) |
| `codenavi.publications` | authoring | Current published revision pointer per problem | unique `{domainId:1, problemId:1}` |
| `codenavi.operations` | submission | Idempotency/recovery operations | unique `{domainId:1, uid:1, purpose:1, keyHash:1}`; `{readyAt:1, createdAt:1}` |
| `codenavi.admission.locks` | submission | Singleton distributed admission lease lock | TTL `{expiresAt:1}` with `expireAfterSeconds:0` |
| `codenavi.executor.capabilities` | judging | Shared executor capability registry heartbeats for cross-process admission and exact routing | unique `{key:1, instanceId:1}`; TTL `{expiresAt:1}` with `expireAfterSeconds:0`; `{key:1, expiresAt:1}` |
| `codenavi.audit` | audit | Audit event log | `{domainId:1, createdAt:-1, _id:-1}` (the staff page sorts `{createdAt:-1,_id:-1}`) |
| `codenavi.contests` | contest | Contest definitions/state | `{domainId:1, status:1, startAt:-1}` |
| `codenavi.contest.registrations` | contest | Contest participation | unique `{domainId:1, contestId:1, uid:1}`; `{domainId:1, contestId:1, joinedAt:1}` |
| `codenavi.contest.clarifications` | contest | Contest clarification Q&A | `{domainId:1, contestId:1, createdAt:-1}` |
| `codenavi.user.profiles` | leaderboard | User profile/progress touch cache backing store | unique `{domainId:1, uid:1}` |
| `codenavi.auth.users` | identity | Real local accounts | unique `{domainId:1, username:1}`; unique `{domainId:1, uid:1}` |
| `codenavi.auth.sessions` | identity | Server-side sessions keyed by HMAC(session id) | `{domainId:1, uid:1}`; TTL `{expiresAt:1}` with `expireAfterSeconds:0` on MongoDB |
| `codenavi.auth.counters` | identity | Atomic uid allocation per domain | `_id` uniqueness; updated through upsert-aware atomic `findOneAndUpdate` |
| `codenavi.auth.resets` | identity | Single-use password-reset tokens, HMAC-hashed | TTL `{expiresAt:1}` with `expireAfterSeconds:0`; `{domainId:1, uid:1, createdAt:-1}` for per-account re-issue; `{tokenHash:1, domainId:1}` for atomic claim |
| `codenavi.auth.emailtokens` | identity | Single-use email-verification tokens, HMAC-hashed | TTL `{expiresAt:1}` with `expireAfterSeconds:0`; `{tokenHash:1, domainId:1}` for atomic claim |
| `codenavi.auth.externals` | identity | Links an external identity (OIDC provider + subject) to a local account | `_id` is the deterministic provider/subject link key, so a link cannot be created twice |
| `codenavi.auth.oidcstates` | identity | Authorization-code `state`/nonce records, bound to the initiating session | TTL `{expiresAt:1}` with `expireAfterSeconds:0` |
| `codenavi.game.runs` | game | One row per distinct `(levelId, canonical topology digest)` reservation per Vietnam day while held or once settled; the daily budget and the free re-run both count surviving rows | `_id` is `domain:uid:dayKey:levelId:designDigest`, so a same-level replay collides instead of consuming budget while the same design on another level is distinct; in-flight rows carry `refs` (holder refcount via atomic `$inc`), `settled` (`commitRunHold` sets `settled: true` once admission succeeds; `releaseRunHold` only removes unsettled rows with `refs <= 0`), and per-holder `holdKeys.<token>` = submit key hash; stale reconciliation before sweep (day-scoped to the current VN day, unsettled rows with `refs <= 0` or `refs >= 1` older than 15 minutes by logical clock) reads admission evidence via `SubmissionAdmissionReadPort` and settles an admitted unit with its `recordId` only when `quotaUnitRef === row._id`, while unadmitted or different-unit stale holds and legacy keyless holds are swept; a delayed commit whose hold was already swept restores the row settled with `refs: 0`; legacy rows without `refs` never match; `{domainId:1, uid:1, dayKey:1}` |
| `codenavi.game.hintunlocks` | game | Which hint tiers a player opened per level - the one progression fact no record replay can reconstruct | unique `{domainId:1, uid:1, levelId:1, tier:1}` |

`codenavi.contest_registrations` (underscore) appears in no row above and has no writer left anywhere in
the tree: it belonged to the pre-standalone contest module that ADR 0009's reachability gate found and the
owner later merged away. The name is recorded here because a dotted-versus-underscore typo is the cheapest
way for a future extraction to grow a phantom table.

## Inventory observations

1. `tasks` is the actual queue collection. `infra/scripts/ops/ops-data.cjs` previously inspected
   `codenavi.tasks` and legacy `users`; that defect is fixed in the current working tree to inspect
   `tasks` and the real auth collections.
2. Session documents store only `HMAC-SHA256(sessionSecret, sid)` as `_id`; the raw session token is
   not persisted. Expiry is enforced both in application code and by the Mongo TTL index.
3. `MemoryStore` is useful for deterministic tests but must not be represented as production persistence.
   Production boot now fails closed without `CODENAVI_MONGO_URL` in staging/production.
4. Hidden testcase privacy is enforced at API projection boundaries, not by separate storage. Therefore
   every new read path must reuse the projection/sanitization layer rather than querying raw records directly.
   Cross-context replay reads go through purpose-specific ports (`SubmissionRecordReadPort`,
   `ProblemReadPort`) whose schema filters live in the owning submission/catalog repositories, not through raw
   collections passed to contest/game/leaderboard. Game uses `SubmissionAdmissionReadPort` as a narrow
   admission-evidence port (record id and quota unit ref) and never receives the raw `codenavi.operations`
   collection.
5. The replay-safe contest/leaderboard design derives standings from finished submit records; there are no
   authoritative score counters to reconcile.
