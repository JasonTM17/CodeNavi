# Feature Inventory

Evidence-based inventory of CodeNavi capabilities. Statuses: VERIFIED (observed in
source at the reviewed snapshot), PARTIAL (present but incomplete or unverified),
MISSING (absent), BLOCKED (present, gated), NOT_APPLICABLE. Baseline gate results
(npm ci / build / check / npm test / test:sql / test:mongo / test:e2e) were
VERIFIED at baseline HEAD 33abcd5. The post-baseline auth slice is now
R1-verified locally (build/check/unit/SQL/Mongo/E2E gates pass) but remains short of
R2/R3 production evidence. `test:patterns:live` is BLOCKED by deliberate fail-closed
`CODENAVI_LOCAL_PATTERN_CERT=1` / GoJudge attestation policy.

## Core judging pipeline (apps/api/src/application/codenavi-service.ts)

| Feature | Status | Evidence |
| --- | --- | --- |
| Submission with idempotency (fingerprint + keyHash, replay-safe) | VERIFIED | `submit()` — operations collection keyed `domainId, uid, purpose, keyHash` (unique index) |
| Run (samples) vs submit purposes | VERIFIED | `execution()` selects samples vs testcases by purpose |
| Custom input runs (algorithm modes only) | VERIFIED | `execution()` rejects `sql_query` and non-algorithm modes for custom input; `customRunVerified` gate on executor |
| Revision lifecycle: draft -> validated -> published -> archived | VERIFIED | `createDraft`, `validateDraft`, `publish`, `archive` |
| Reference/mutant validation with cancellation budget | VERIFIED | `validateDraft()` — reference must AC twice (stability), all mutants must WA; AbortController + budget timeout |
| Publication lock (lease token + epoch) | VERIFIED | `publicationLock()` — 30s lease, epoch fencing, `PUBLICATION_BUSY`/`PUBLICATION_LEASE_EXPIRED` |
| Worker queue: claim/lease/heartbeat/reconcile | VERIFIED | `drainQueue`, `executeTask` (leaseMs 10s-120s, default 30s), heartbeat interval, reconcile every 5s |
| Verdict mapping (AC/WA/CE/RE/TLE/MLE/OLE/SE) | VERIFIED | `nativeStatus` map |
| Custom-run result sanitization + digest checks | VERIFIED | `finalize()` uses `domain.sanitizeCustomRunResult` and customInputDigest fences |
| System-design previews, stars (1-3), monthly cost | VERIFIED | `finalize()` via `sanitizeSystemDesignPreview`; stars clamped to safe integer 1..3 |
| Design-pattern previews | VERIFIED | `finalize()` via `sanitizeDesignPatternPreview` |
| Pending-work backpressure | VERIFIED | `QUEUE_OVERLOADED` 429 when active records >= `maxPending` (default 1000) |

## Store-backed capability registry (VERIFIED locally, load-bearing)

Execution still uses a local `Map<string, Executor>` roster keyed by `mode:runtimeId`, but admission
and certification also read the durable `codenavi.executor.capabilities` registry through
`sharedCapabilityMap()`. Consequences:

- A process without a live certified registration cannot admit work (`CAPABILITY_UNAVAILABLE` 503);
  registration rows carry instance identity, heartbeat and expiry rather than pretending that a local
  map is cluster-wide state.
- Registration is fail-closed: `registerExecutor` rejects duplicates (409) and requires `execute`,
  `version`, `cancellationSafe`, `runtimeDigest` matching `^sha256:[0-9a-f]{64}$`, and `evidenceRef`
  (`EXECUTOR_NOT_CERTIFIED` 503).
- Publications carry runtime certificates validated against the shared registry. Local validation still
  requires a local roster because it executes reference and mutant solutions in-process; the split
  rehearsal proves the HTTP/worker roles over shared Mongo, not a live multi-container deployment.
- Local pattern executors are deliberately blocked without `CODENAVI_LOCAL_PATTERN_CERT=1` (see gate
  table below).

## Contests and social features

| Feature | Status | Evidence |
| --- | --- | --- |
| Contest create (problems must be public + published) | VERIFIED | `createContest()` — hidden/unpublished problems rejected 400 |
| Contest list/detail with participant counts, visibility-gated problem titles | VERIFIED | `listContests`, `contestDetail` |
| Registration (idempotent upsert, ends check, submit permission) | VERIFIED | `registerContest` |
| Scoreboard with frozen window and replay-safe projection | VERIFIED | `contestScoreboard()` — built only from finished submit records in [startAt, endAt) |
| Clarifications Q&A + announcements (staff-gated, registration-gated) | VERIFIED | `listClarifications`, `createClarification`, `answerClarification` (answer-once 409) |
| Archive contest (owner or staff) | VERIFIED | `archiveContest` |
| Leaderboard from finished public submit records | VERIFIED | `leaderboard()` |
| User profiles (first/last seen, displayName, 5-min touch cache LRU 5000) | VERIFIED | `touchUser` |
| Bookmarks | VERIFIED | `getBookmark`/`setBookmark` |
| Catalog search/filter (q, tag, difficulty, mode, progress) with pagination | VERIFIED | `catalog()` -> `store.catalogQuery` |
| Hidden problem visibility (viewHidden permission or owner) | VERIFIED | `canViewProblem` |
| Audit log | VERIFIED | `log()` -> `codenavi.audit` |

## Auth slice — VERIFIED locally at R1

Real scrypt auth, store-backed HMAC sessions, auth UI, and production hardening are
implemented. Final local gates pass: build/check, 297 unit tests, 63 SQL tests,
Mongo lifecycle/auth integration, and 51/51 Chromium E2E scenarios. This is not
complete production identity or R2/R3 release evidence; see
`docs/audit/auth-slice-verification.md` and `docs/audit/security-findings.md`.

## Frontend (apps/web/src/core/state/state.mjs)

| Feature | Status | Evidence |
| --- | --- | --- |
| Single encapsulated client store (session, capabilities, editor) with atomic session invalidation | VERIFIED | `clientStore`, `invalidateSession` |
| Track taxonomy: 67 problems = 20 algorithm + 20 SQL + 12 system design + 15 design patterns | VERIFIED | frozen `TRACKS` array; `problemTrack` maps modes to tracks |
| Catalog filtering (track/mode/difficulty/progress/runtime/tag/q) | VERIFIED | `filterCatalogItems` |
| System-design cost model (17 component types x 4 tiers, shard/standby/semantic-cache modifiers) | VERIFIED | `SYSDESIGN_COMPONENT_COSTS`, `nodeMonthlyCost`, `computeTopologyCost` |
| Topology validation (1-40 nodes, <=80 edges, node id charset, allowed-components) | VERIFIED | `validateLocalTopology` |
| Topology auto-layout + non-overlap placement | VERIFIED | `autoLayoutTopology`, `nextNonOverlappingPos` |
| Draft persistence + pruning (keep 2 per problem/revision/runtime) | VERIFIED | `draftKey`, `pruneDrafts` |
| Custom input parsing (stdin/JSON, 64 KiB cap) | VERIFIED | `customRunInput` |
| Poll-friendly record merge (generation/sequence fencing) | VERIFIED | `newerRecord`, `applyPolledRecord` |
| Star glyph rendering (0-3) | VERIFIED | `starGlyphs` |

## Problem distribution (VERIFIED, frontend TRACKS; backend seeds not re-verified in this pass)

- Total: 67
- algorithm: 20
- sql (mode `sql_query`): 20
- system_design: 12
- design_pattern: 15

Backend problem documents are stored per-domain in the `problems` collection
(`domainId` + `docId` unique); the 67-problem distribution itself is asserted by
the frontend track constants — the seed data files were not read in this pass,
so the per-track counts are VERIFIED as declared constants, PARTIAL as live
catalog counts.
