# ADR 0009 — Modular monolith with explicit service boundaries

- Status: accepted
- Date: 2026-12-08
- Supersedes: nothing. Extends ADR 0001 (platform foundation) and ADR 0002 (native lifecycle and fencing).

## Context

CodeNavi ships as one Node.js process (`node:http`) plus an out-of-process Python SQL
worker. The repository grew a flat taxonomy (`backend/`, `frontend/`, `problems/`,
`services/sql-worker/`) that mixed deployable units, shared libraries, content and
runtime workers in the same namespace. Inside the API, `CodeNaviService` (≈1 950 lines)
owned 15 MongoDB collections and ~60 methods spanning eight business capabilities
(identity, catalog, authoring, submission, judging, contest, leaderboard, audit), so no
capability had an addressable boundary. That shape blocks any future split into
independently deployable services: a service cannot be extracted while its state, its
rules and its callers are entangled in one class.

## Decision

Adopt a **modular monolith**: one deployable process today, organised so that each
bounded context is a separable unit.

### 1. Repository taxonomy separates deployable units from libraries and content

| Directory | Kind | Rule |
|---|---|---|
| `apps/api/` | deployable unit | HTTP edge + composition root. Owns process lifecycle. |
| `apps/web/` | deployable unit | Browser SPA. Talks to `apps/api` over HTTP only. |
| `packages/*` | shared library | No business policy, no process lifecycle, no I/O. |
| `workers/sql/` | out-of-process worker | Isolated execution boundary (SQL engines). |
| `content/problems/` | content | Problem bank; no code, no runtime. |
| `infra/`, `docs/`, `tests/` | supporting | Unchanged responsibilities. |

The rule that makes this taxonomy useful: a directory's kind determines what may depend
on it. `apps/*` may depend on `packages/*`; `packages/*` may never depend on `apps/*`;
`content/` and `workers/` are leaf inputs.

### 2. `apps/api/src` is layered, and contexts are the unit of future extraction

Every business capability now has its own directory, and each one owns its state
access, its rules and its HTTP surface:

```
apps/api/src/
├── main.ts              boot, env validation, fail-closed configuration
├── app.ts               edge assembly: server lifecycle, route registration
├── application/         composition root — the only place that wires contexts together
├── transport/           per-request contract shared by every context's http.ts
├── bootstrap/           start-up orchestration that drives the facade (dev seeding)
├── contexts/            bounded contexts — one directory per future service
│   ├── identity/        users, sessions, credentials, auth cookie format
│   ├── catalog/         problems, bookmarks, visibility
│   ├── authoring/       revisions, publications, manifest archives
│   ├── submission/      records, record histories, idempotency ledger
│   ├── judging/         tasks, operations, executor capability registry
│   ├── leaderboard/     replay-only ranking projections
│   ├── contest/         contests, registrations, clarifications, scoreboard
│   ├── game/            campaigns, runs, hint unlocks
│   └── audit/           append-only writes + read-only admin queries
├── executors/           runtime adapters (algorithm, pattern, sql, sysdesign)
├── platform/            shared kernel: store, ports, http, rate-limit, ids
└── domain/              pure rules, no I/O
```

Each context separates `controller/`, `dto/`, `service/` and `repository/`; the context root holds
only `http.ts`, a thin façade over `controller/`. `app.ts` composes the nine route handlers into
`API_ROUTES`; adding a capability is adding a directory plus one entry in that list.

The dependency direction that makes extraction cheap:

```mermaid
graph TD
    subgraph edge["Edge (may see the facade)"]
        MAIN["main.ts / app.ts"]
        APP["application/ — composition root"]
        BOOT["bootstrap/"]
        TR["transport/ — ApiContext contract"]
    end
    subgraph contexts["contexts/* — one directory per future service"]
        ID["identity"]
        CAT["catalog"]
        AUT["authoring"]
        SUB["submission"]
        JDG["judging"]
        LB["leaderboard"]
        CON["contest"]
        GAME["game"]
        AUD["audit"]
    end
    subgraph kernel["Shared kernel (leaf-most)"]
        EX["executors/"]
        PF["platform/ — store, ports, http, rate-limit"]
        DM["domain/ — pure rules"]
    end
    MAIN --> APP
    MAIN --> TR
    BOOT --> APP
    APP --> contexts
    APP --> EX
    TR --> APP
    contexts -- "http.ts / controller/ only" --> TR
    contexts -- "ports, never a sibling" --> PF
    contexts --> DM
    EX -- "ExecutorRegistryPort" --> PF
    PF --> DM
```

Cross-context traffic goes through an interface in `platform/contracts/ports.ts` that the
composition root implements — never through an import of the other context's class.

### 3. The seams are named, not implied

Two dependencies used to be invisible and are now explicit, because each one is
exactly what has to become a network call when a context is lifted out:

| Seam | Declaration | Becomes, on extraction |
|---|---|---|
| `SubmissionDeps.replayReservation` | late-bound function property on the submission context | a call into the judging service |
| `JudgingSubmissionPort.materializeOperation` | the judging side of the same replay | a client implementing that port |
| `IdentityPort` | transport's `ctx.auth` | an HTTP/gRPC auth client |
| `ExecutorRegistryPort` | what an executor needs from its host (`registerExecutor`) | registration with a remote capability registry |

`materializeOperation` is held as an **instance property** on the composition root, not
a prototype method, precisely so an operator hook (or a test) can replace the
materialization step after construction and have every caller — including code inside
extracted contexts — observe the replacement.

### 4. Extraction order is fixed, and each step has an exit criterion

Extraction proceeds from lowest to highest coupling. A context is extracted only when
its exit criterion is met; until then it stays in-process behind the facade.

| Order | Context | Owns | Exit criterion before extraction |
|---|---|---|---|
| 1 | identity | `codenavi.auth.*` | Sessions already store-backed; no in-process session map. |
| 2 | audit | `codenavi.audit` | Append-only writes and read-only admin queries; no cross-context writes. |
| 3 | leaderboard | `codenavi.user.profiles` | Projections are pure replays of finished records. |
| 4 | catalog | `problems`, `bookmarks` | Reads never reach into judging state. |
| 5 | authoring | `codenavi.revisions`, `codenavi.publications` | Revision immutability and publication lock proven. |
| 6 | contest | `codenavi.contests`, `codenavi.contest.*` | Scoreboard replays from authoritative submissions. |
| 7 | submission | `records`, `record.histories` | Idempotency keys and fencing independent of judging. |
| 8 | judging | `tasks`, `codenavi.operations`, `codenavi.executor.capabilities` | Shared capability registry, lease fencing, reconciler. |
| 9 | game | `codenavi.game.runs`, `codenavi.game.hintunlocks` | Owner-approved after judging; campaign/run projection and run-reservation compensation need service-specific deployment evidence. |

The table's right-hand column is about *state and behaviour*. The prerequisite this ADR
adds is structural and is already satisfied for all nine contexts: none of them imports
another. That is what §5 enforces, so the exit criteria below are the remaining work, not
the directory layout.

### 5. Boundaries are enforced by a gate, not by review discipline

`infra/scripts/gates/boundaries.mjs` resolves every relative and workspace-aliased import in
`apps/`, `packages/` and `workers/` and fails on a forbidden direction. It runs inside
`npm run check`, so a violation breaks the build rather than surviving review.

The gate is itself under test (`tests/infra/service-boundaries.test.mjs`): every rule must
fire on its illegal edge and stay silent on the legal edge next to it, the live tree must
produce zero failures, and every declared exemption must still match a real edge. Deleting a
rule, making one always-true, or letting an exemption go stale fails `npm test`, so the
enforcement cannot be quietly disabled.

| Rule | Contract | Extraction it protects |
|---|---|---|
| `domain-pure` | `domain/` imports no other API layer | rules stay copyable into a new service |
| `platform-leaf` | `platform/` never depends on a context or on composition | the shared kernel stays shareable |
| `context-no-siblings` | `contexts/a` never imports `contexts/b` | a context moves as one unit |
| `context-no-composition` | contexts never import `application/` or `bootstrap/` | no context knows the monolith exists |
| `context-dto-pure` | context `dto/` maps request/response and never imports its `service/`, `repository/`, `controller/` or HTTP facade | DTOs stay a leaf inside the context |
| `context-controller-no-persistence` | context `controller/` never imports `repository/` or the platform store | controllers only orchestrate via services |
| `context-service-no-edge` | context `service/` never imports `controller/` or the context HTTP facade | use cases stay transport-free |
| `context-repository-no-use-case` | context `repository/` never imports `service/`, `controller/` or the HTTP facade | persistence stays below orchestration |
| `transport-via-http` | only `contexts/*/http.ts` and `contexts/*/controller/` may import the transport contract | service logic stays transport-free |
| `executor-no-facade` | executors depend on `ExecutorRegistryPort` only | an executor can run in another container |
| `executor-track-isolated` | an executor track never imports another track's modules or root compatibility facade | judge tracks stay independent adapters; shared helpers move to `platform/` |
| `transport-no-context` | `transport/` names no concrete context | the edge is reusable per service |
| `bootstrap-no-transport` | `bootstrap/` wiring never imports `transport/` | the same wiring boots the headless judging tier |
| `worker-headless` | `worker.ts` reaches no transport, no context, no other entrypoint | the dispatcher is composed, not coupled to HTTP |
| `packages-no-apps` | `packages/*` never depend on a deployable unit | libraries stay publishable |
| `workers-leaf` | `workers/` never import `apps/` | the SQL worker stays language-isolated |
| `web-http-only` | `apps/web` never imports server source | the SPA is already a separate deployable |
| `web-feature-no-siblings` | a web feature never imports another | each feature is a future micro-frontend |
| `web-shared-leaf` | `core/` and `components/` never reach into a feature | shared UI stays shareable |
| `web-domain-leaf` | `apps/web/src/domain/` holds pure client rules only | mirrors `apps/api/src/domain/` |
| `content-no-runtime-import` | runtime source under `apps/`, `packages/` or `workers/` never imports from `content/` | the content bank stays data, read through file paths |

In addition to the edge rules, the gate rejects **import cycles** anywhere in the
`apps/`, `packages/` and `workers/` graph (`cycleFindings`): a cycle means neither module can be lifted without
the other, so each cycle is reported once with its path and must be broken by extracting the shared
seam or inverting the dependency. The live graph currently has zero cycles.

`apps/web/src/features/` contains route-level UI slices; shared rendering lives in
`components/` and pure client rules in `domain/`. Web feature names are not claimed to mirror
API bounded-context names one-to-one.

The exemption inventory is empty. The gate reports any future exemption as **stale** when the
edge it waives no longer exists, so the list can only shrink. Both practice editors now live in
shared components, and workspace consumes them without a sibling-feature import.

### 6. What is explicitly NOT decided here

- No service is split out of the process in this ADR. Extraction is a later, separately
  gated change that needs its own benchmark and deployment evidence.
- No database is split. MongoDB remains the single authoritative store; per-context
  ownership is a code-level rule, not a physical separation.
- No message broker is introduced. Cross-context calls stay in-process until a context
  meets its exit criterion.

## Consequences

**Gained**

- Every deployable unit, library, worker and content set has an unambiguous home.
- A future service extraction is a directory move plus an interface, not a rewrite.
- `CodeNaviService` is a composition root: ~340 lines of ports, aliases and thin
  delegation, with the capability logic living in its context. It is no longer a
  1 950-line owner of fifteen collections.
- The import direction is enforced by `npm run check`, not by review discipline.
- The browser app separates route-level features from shared components and pure domain rules,
  so cross-feature UI has an explicit owner instead of a sibling import.

**Cost / risk**

- Nine contexts plus `transport/` and `bootstrap/` mean more files to navigate before a
  reader sees one flow end to end. Mitigated by `docs/architecture-current.md` and by the
  route list in `app.ts` naming every context in one place.
- The facade still exposes the union of every context's public methods, so callers can
  reach a capability through it. That is intentional during extraction: the gate prevents
  *context-to-context* coupling, and call-site migration to context receivers is a later,
  mechanical change.
- Shared practice editors live under `components/`; the frontend exemption inventory is empty.
  Any future exception needs a written rationale and removal condition in the gate file.
- Path churn touched build config, Docker, CI scripts, tests and docs in one change.
  Mitigated by the gate evidence below.

**Evidence at acceptance**

`npm run build`, `npm run check` (including the boundary gate), `npm test` (including the
boundary self-test), `npm run test:sql`, `npm run test:mongo` and `npm run test:e2e` pass on
the tree this ADR describes. `npm run test:patterns:live` remains gated behind
`CODENAVI_LOCAL_PATTERN_CERT=1` and is `BLOCKED`, not `PASS`.

**Invariants preserved**

Untrusted code never executes in the web process; hidden testcases never reach the
public API; runs never affect solved/rating/contest state; verdicts are never decided by
AI; standings remain replays of authoritative submissions (ADR 0008).

## Amendment — 2026-12-08: the split rehearsed as processes, not prose

The decision above still stands: no context is extracted as a service, and this ADR does not
authorize one. What changed is the strength of the claim *"extraction is a directory move"*. It is
now demonstrated by two OS processes that use the shipped entrypoints, and the two places where the
claim was false have been closed.

Added, all inside the monolith's own tree:

- `apps/api/src/bootstrap/config/runtime-config.ts` — one parser for `CODENAVI_ROLE=http|worker|all`, with
  `servesHttp` and `dispatches` derived independently of the legacy `CODENAVI_WORKER=0` switch. Every
  deployable entrypoint reads it, so a second role cannot invent defaults that only work on a laptop.
- `apps/api/src/bootstrap/judge/judge-runtime.ts` — one executor roster plus a drainable runtime
  (`advertise()`, `drain(signal)`). Two rosters is how a split deployment silently drops one track.
- `apps/api/src/worker.ts` — the judging tier with no HTTP listener, no session secret and no
  catalog seeding, and an explicit keep-alive anchor because every judging timer is `unref()`-ed.
- `compose.yaml` `dispatcher` service (`profiles: [split]`): the same anchored image, `database` and
  `control` networks only, secrets without `session_key`, healthcheck on its own heartbeat rows in
  `codenavi.executor.capabilities`. `CODENAVI_INSTANCE_ID` makes those rows attributable per
  container; without it a replica could be declared healthy by a sibling's heartbeat.

Closed seams (both silent in one process):

1. Certificates were pinned from `service.capabilities`, the local roster. A web-only tier therefore
   published revisions that no submission could satisfy. Certification now reads the shared registry;
   validation still requires a local roster because it executes reference and mutant solutions
   in-process.
2. A role-`worker` process exited itself right after boot (empty event loop). Proven fixed by
   `tests/api/process-roles.test.ts`, which asserts the tier is still alive after the reconcile window.

Evidence: `tests/api/role-split.integration.ts` (also `npm run test:split`, registered in
`npm run test:mongo`) starts `worker.ts` against MongoDB, runs a web tier with `judgeRoster: false`
and `worker: false`, asserts that tier registers zero executors, accepts `POST /runs` with `202`, and
observes the judging tier finalize it: `CROSS_PROCESS_JUDGE_PASS record=6b17ad9eec32464ef2cd26ea
latencyMs=3963` with the monolith's `WA` verdict. The same test then kills the judging tier and asserts
the degradation is loud rather than silent — `CROSS_PROCESS_FAILCLOSED_PASS`, the catalog still
returns 67 problems, and a new run is refused `503 CAPABILITY_UNAVAILABLE`. Latency is bounded by
`RECONCILE_INTERVAL_MS = 5000`; a broker or a claim-notify path is the first thing an actual
extraction would replace.

Two boundary rules carry this in CI: `bootstrap-no-transport` and `worker-headless`, each with its
mutation-proven case pair in `tests/infra/service-boundaries.test.mjs`.

Still not done, deliberately: the split topology has no live `docker compose up` acceptance record,
no per-service resource sizing beyond the copied limits, and no second datastore. Those belong to the
extraction change this amendment makes cheaper, not to this ADR.

### The same amendment adds a second half to the gate: reachability

Direction rules say an edge is legal. They cannot say a module is *used*, and an unused module inside
`contexts/` is the failure mode this ADR cares about most: extracting a context is a directory move, so
whatever the directory contains moves too — including a second implementation of a contract the live
process never calls, and a collection name no running code reads.

`infra/scripts/gates/boundaries.mjs` therefore walks the import graph from the three production entrypoints
(`app.ts`, `main.ts`, `worker.ts`) and fails when any other module under `apps/api/src` is unreachable.
Existing debt is not hidden by the rule; it is named. The `ORPHANS` inventory carries each unreachable
module with a reason and a removal condition, and the gate fails in three directions — a module that
becomes unreachable without being listed, a listed module that no longer matches the tree, and a listed
module whose entry skips either field, so the inventory cannot be used to park dead code quietly.
`tests/infra/service-boundaries.test.mjs` proves all three firings against a synthetic graph, so the gate
cannot be neutered without turning the build red.

The first run of that gate found real duplication rather than trivia. `apps/api/src/contexts/contest/`
held four modules no entrypoint reached — `contest-service.ts`, `project.ts`, `routes.ts`, `types.ts` —
a pre-standalone contest lifecycle kept alive only by its own tests. It duplicated what the wired path
already does (`contest-context.ts` + `contest/http.ts` + `computeScoreboard` in `domain/contest.cjs`) and
it opened `codenavi.contest_registrations`, a collection the live context never reads or writes because it
owns `codenavi.contest.registrations` instead. Two standings projections for one public contract, and two
names for one datastore, is exactly the drift that turns a directory move into a rewrite.

Deleting that quartet was an owner decision, not an ADR decision, so it stayed in the tree as tracked debt
with a removal condition until the owner asked for it to be merged and removed. That merge is now done, and
it was coverage-preserving rather than a plain deletion: the properties the dead suites proved were ported
onto the wired path as `tests/api/contest-projection.test.ts`, 36 cases against `computeScoreboard` in
`domain/contest.cjs` and `handleContestHttpApi` in `contexts/contest/http.ts`, replacing the 32 they had
proved against code nothing runs. Two dead properties were deliberately not ported: duplicate-`recordId`
suppression, which the live single-`_id` scoreboard query makes unreachable, and the draft / slug /
private-visibility lifecycle, which no shipped surface ever served. Current state: `41 API modules, every
one reachable from a production entrypoint except 0 tracked orphan(s)`, with the inventory empty by design
and the mechanism left in place so the next such finding has to be written down before it can be tolerated.

The third half of the gate is the datastore. An extraction is only mechanical if the moved directory also
takes its collections with it, so `DATA_OWNERSHIP` declares one owning context per collection and the gate
counts who actually opens each one: an undeclared collection, a second writer, a moved owner and a
declaration nobody opens are all build failures. Measured on the live tree: `22 collections opened by a
context, each by exactly one owner`. Five of them
(`problems`, `bookmarks`, `records`, `tasks`, `record.histories`) carry `lineage: true` because they are the
native Hydro shapes kept as a compatibility lineage; the rest are `codenavi.*` with dotted segments only —
the underscore form is exactly how the now-deleted contest module ended up opening `codenavi.contest_registrations`
next to the live `codenavi.contest.registrations`. What this buys is concrete: the day a context gets its
own database, its migration list is already written and cannot silently grow a foreign table.

The ADR's own rule table is bound the same way, because a gate whose contract lives only in code is a gate
nobody outside the build can read: section 5 must publish one row per entry in `RULES`, and a rule missing
from the table, an extra row, a duplicate and a renamed section all fail `npm run check`. Writing that
assertion found real drift on its first run — the table still had 13 rows while the gate had grown to 15
rules, so the two process-split rules this amendment introduced (`bootstrap-no-transport`, `worker-headless`)
were enforced but unpublished. They are in the table above now, and the gate keeps them there.

That list is also published for humans, in the "Authoritative collections" table of
`docs/audit/database-inventory.md`, and a published copy is a second source of truth — the same class of
fault this amendment exists to catch. So the fourth assertion of the gate compares the two row by row: a
collection the inventory owns but the doc omits, an owner the doc disagrees with, a doc row for a collection
nothing is declared to open, a duplicated row and a renamed section are all build failures. Current state:
`22 rows in docs/audit/database-inventory.md name the same owner as DATA_OWNERSHIP`. The doc table is a
manifest now, not prose: whoever changes ownership changes both or the build says so. The same assertion
runs against the rule table in section 5 — one row per entry in `RULES`, no more and no less — because a
rule that is enforced but unpublished is a contract nobody outside the build can read.

## Amendment — 2026-12-17, current revision 2026-12-23: layered context internals and web Design System

The dated acceptance evidence above remains historical. Where earlier present-tense structural
descriptions differ, this amendment is the current description. The owner ruling on 2026-12-23
extends section 4 with `game` at position 9 after `judging`; it does not authorize a service or
database split.

- Nine bounded contexts now exist: identity, catalog, authoring, submission, judging, leaderboard,
  contest, game and audit. Nine HTTP route handlers are mounted; audit exposes read-only
  `GET /admin/audit` while its write path remains append-only.
- Every context separates `controller/`, `dto/`, `service/` and `repository/`, including audit.
  Context roots expose only `http.ts` (thin re-export of `controller/`); there are no legacy service or
  context root façades. `application/codenavi-service.ts` wires
  repositories and ports as the composition root.
- The current extraction sequence is **identity → audit → leaderboard → catalog → authoring →
  contest → submission → judging → game**. The owner explicitly approved `game = 9` after reviewing
  the controller → service submission call, repository record reads, and catalog-wired campaign data;
  this records sequence only and is not evidence that a standalone game service has been deployed.
- Judging depends on the narrow `JudgingRecordStore` interface. The submission-owned
  `SubmissionRecordStore` adapter preserves lease/generation/attempt/sequence predicates and the
  replaceable `replayReservation` materialization seam; raw record/operation collections are not
  handed to judging.
- Browser System Design pure rules live under `domain/sysdesign/`, while workbench/canvas/inspector/
  palette rendering lives under `components/system-design/`; legacy exports remain façades. The
  Pattern renderer is shared at `components/pattern-studio.mjs`, so workspace has no sibling-feature
  import. CSS lives under `styles/design-system/` behind four ordered import façades, with ownership
  documented in `docs/design-system.md`.
- Current gate snapshot: 153 API modules with 0 tracked orphans, 24 collections matching 24 inventory
  rows, 21 published rules, 0 import cycles and zero documented exemptions. Architecture tests cover real layers, thin
  façades, the narrow port and synthetic regex firing; boundary tests additionally cover synthetic
  non-http transport paths; `tests/e2e/design-system.test.mjs` pins stylesheet URL/import order.
- Judge-plane folder partition (2026-12-25, ADR 0012): the four judge adapters live under
  `apps/api/src/executors/{algorithm,pattern,sql,sysdesign}/executor.ts`; the root
  `*-executor.ts` files are thin compatibility facades, and `algorithm/` owns the GoJudge transport,
  dev-local sandbox, attestation and sandbox contract modules. `tests/infra/folder-layout.test.mjs`
  pins the track folders, facade shape, the nine-context layered shape, purpose-grouped
  `infra/scripts/` folders, data-only `content/`, absent legacy flat directories, non-empty web
  feature slices and the read-only pinned CI workflow, so a folder move cannot silently drift from
  the published infrastructure map.
- Backend shared-kernel partition (2026-12-25, ADR 0012): `apps/api/src/platform/` holds
  `contracts/` (ports, errors), `execution/` (execution-spec, grading-ids), `http/` (request,
  response, rate-limit), `messaging/` (SMTP), `observability/` (routing, logger, metrics, index) and
  the `store.ts` facade over `store/`. `apps/api/src/bootstrap/` holds `config/`, `content/`,
  `judge/` and the runtime `lifecycle.ts`; `apps/api/src/transport/openapi.ts` is a thin facade over per-domain path modules under
  `transport/openapi/`. The folder-layout gate pins each layout; boundary rules are unchanged.
- Folder partition (2026-12-24): `platform/store.ts` is a thin facade over `platform/store/`
  (`types.ts`, `query.ts`, `memory-store.ts`, `mongo-store.ts`); `components/pattern-studio.mjs` is a
  facade over `components/pattern-studio/` (`index.mjs`, `blueprint.mjs`, `verdict.mjs`, `labels.mjs`);
  and `components/sd-verdict.mjs` is a facade over `components/system-design/verdict.mjs`.
  Structural tests in `tests/infra/service-boundaries.test.mjs` assert each facade stays thin and every
  nested relative import resolves. The engine capability extension and its deliberate golden-vector
  re-scoring note live in ADR 0011; this folder partition changes no boundary rule, ownership row or
  extraction order.
- Judge-track shared identity (2026-12-27, J6.0): `apps/api/src/platform/execution/evidence-identity.ts`
  now owns `isReleaseCommit`, `isSha256Identity` and `sha256EvidenceDigest`;
  `apps/api/src/executors/algorithm/executor-attestation.ts` re-exports them for algorithm callers,
  while SQL and Pattern import the platform module directly. The `executor-track-isolated` rule rejects
  imports between tracks (including through a root compatibility facade or re-export) and allows shared
  dependencies only from their explicit `platform/` home; `tests/infra/service-boundaries.test.mjs`
  carries its illegal/legal controls and `tests/infra/folder-layout.test.mjs` pins the new file.
- Phase 03 D8.D/D9.C finish (2026-12-28): `apps/api/src/bootstrap/lifecycle.ts` owns the `createApp`
  server/store start and idempotent close lifecycle helpers; `packages/contracts/src/preview-filter.cjs`
  owns the public System Design/Design Pattern preview sanitizers re-exported unchanged by
  `packages/contracts/index.cjs`; `CatalogQueryPort` is published in `platform/contracts/ports.ts`
  and implemented by `CatalogRepository` alongside `ProblemReadPort`.

See `docs/architecture-current.md` for the current runtime/module topology and
`docs/api-contracts.md` for the unchanged HTTP contract plus the layered code map.

