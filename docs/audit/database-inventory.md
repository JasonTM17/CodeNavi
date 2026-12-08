# Database Inventory

Evidence source: `apps/api/src/modules/core/codenavi-service.ts`,
`apps/api/src/modules/core/auth-service.ts`, and `apps/api/src/repositories/store.ts` in the
current working tree. This is an inventory of the standalone monorepo, not stale Hydro docs.

## Store implementations

| Store | Role | Evidence-backed behavior | Limitations |
| --- | --- | --- | --- |
| `MemoryStore` | Development, unit tests, trusted fixture integration | Mongo-like filters/operators, unique-index enforcement with E11000-style errors, projections, upsert-aware `findOneAndUpdate`, aggregation subset, `ping()` | Process-local and non-durable; TTL indexes are enforced deterministically on collection activity for dev/test parity, but there is no background sweeper and MemoryStore remains non-durable/non-production |
| `MongoStore` | Production-target authoritative store | Real MongoDB collections/indexes, `catalogQuery` aggregation, `ping()`; lifecycle integration passes locally | Linux CI certification still pending; Windows exact-source backup/restore drill now has partial ACL/record/revision/export/history/progress evidence, not production/off-host acceptance |

## Authoritative collections

| Collection | Purpose | Indexes declared in source |
| --- | --- | --- |
| `problems` | Problem documents visible through catalog and ownership rules | unique `{domainId:1, docId:1}` |
| `bookmarks` | Per-user problem bookmarks | unique `{domainId:1, pid:1, uid:1}` |
| `records` | Submission/run records and public/private result projections | `{domainId:1, uid:1, codenavi.createdAt:-1}`; `{codenavi.lifecycle:1, codenavi.leaseUntil:1}`; `{domainId:1, codenavi.purpose:1, pid:1, codenavi.createdAt:1}`; `{domainId:1, codenavi.purpose:1, codenavi.lifecycle:1, codenavi.createdAt:1, _id:1}` |
| `record.histories` | Record history/audit projection | none declared in `initialize()` |
| `tasks` | Trusted judge queue tasks with exact capability routing fields (`capabilityKey`, `executorVersion`, `runtimeDigest`) | `{type:1, status:1, priority:1, createdAt:1}`; `{type:1, status:1, capabilityKey:1, priority:1, createdAt:1}` |
| `codenavi.revisions` | Immutable problem revisions and validation state | `{domainId:1, problemId:1, createdAt:-1}` plus the revision cursor unique index declared in source |
| `codenavi.publications` | Current published revision pointer per problem | unique `{domainId:1, problemId:1}` |
| `codenavi.operations` | Idempotency/recovery operations | unique `{domainId:1, uid:1, purpose:1, keyHash:1}`; `{readyAt:1, createdAt:1}` |
| `codenavi.admission.locks` | Singleton distributed admission lease lock | TTL `{expiresAt:1}` with `expireAfterSeconds:0` |
| `codenavi.executor.capabilities` | Shared executor capability registry heartbeats for cross-process admission and exact routing | unique `{key:1, instanceId:1}`; TTL `{expiresAt:1}` with `expireAfterSeconds:0`; `{key:1, expiresAt:1}` |
| `codenavi.audit` | Audit event log | `{domainId:1, createdAt:-1}` |
| `codenavi.contests` | Contest definitions/state | `{domainId:1, status:1, startAt:-1}` |
| `codenavi.contest.registrations` | Contest participation | unique `{domainId:1, contestId:1, uid:1}`; `{domainId:1, contestId:1, joinedAt:1}` |
| `codenavi.contest.clarifications` | Contest clarification Q&A | `{domainId:1, contestId:1, createdAt:-1}` |
| `codenavi.user.profiles` | User profile/progress touch cache backing store | unique `{domainId:1, uid:1}` |
| `codenavi.auth.users` | Real local accounts | unique `{domainId:1, username:1}`; unique `{domainId:1, uid:1}` |
| `codenavi.auth.sessions` | Server-side sessions keyed by HMAC(session id) | `{domainId:1, uid:1}`; TTL `{expiresAt:1}` with `expireAfterSeconds:0` on MongoDB |
| `codenavi.auth.counters` | Atomic uid allocation per domain | `_id` uniqueness; updated through upsert-aware atomic `findOneAndUpdate` |

## Inventory observations

1. `tasks` is the actual queue collection. `infra/scripts/ops-data.cjs` previously inspected
   `codenavi.tasks` and legacy `users`; that defect is fixed in the current working tree to inspect
   `tasks` and the real auth collections.
2. Session documents store only `HMAC-SHA256(sessionSecret, sid)` as `_id`; the raw session token is
   not persisted. Expiry is enforced both in application code and by the Mongo TTL index.
3. `MemoryStore` is useful for deterministic tests but must not be represented as production persistence.
   Production boot now fails closed without `CODENAVI_MONGO_URL` in staging/production.
4. Hidden testcase privacy is enforced at API projection boundaries, not by separate storage. Therefore
   every new read path must reuse the projection/sanitization layer rather than querying raw records directly.
5. The replay-safe contest/leaderboard design derives standings from finished submit records; there are no
   authoritative score counters to reconcile.
