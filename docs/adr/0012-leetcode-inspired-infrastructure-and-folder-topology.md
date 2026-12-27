# ADR 0012 — LeetCode-inspired infrastructure layers and folder topology

- Status: accepted
- Date: 2026-12-25
- Extends: ADR 0009 (modular monolith and service boundaries), ADR 0011 (System Design capability envelope)

## Context

CodeNavi is an online-judge and engineering-arena platform. Its runtime pieces already follow the
usual online-judge split — browser client, HTTP API, bounded business contexts, a judging tier,
sandbox/executor adapters, content catalogs, and MongoDB — but the repository layout did not make
those infrastructure layers obvious at folder level:

- the judge plane was a flat `apps/api/src/executors/` directory mixing algorithm orchestration,
  GoJudge transport, dev-local sandboxing, attestation, and three other tracks;
- there was no repository-owned CI workflow, so every verification result depended on a local
  shell and could not be reviewed as platform infrastructure;
- there was no single published map explaining how the folders map to a LeetCode-style architecture
  (client/edge → API/product domains → submission/judge plane → data/content → delivery infrastructure).

The goal is not to copy LeetCode's proprietary code or split the monolith prematurely. The goal is
to adopt the proven **layering and ownership model** of a large problem-solving platform while keeping
CodeNavi's deterministic, fail-closed gates and single-process deployable.

## Decision

### 1. Keep the deployable taxonomy and name its infrastructure zones

The repository keeps the ADR 0009 top-level taxonomy:

| LeetCode-style layer | CodeNavi folder(s) | Contract |
| --- | --- | --- |
| Problem-solving client | `apps/web/` | Static ESM app; HTTP + cookie session only, never imports server code |
| API edge and product domains | `apps/api/src/{app,main,worker}.ts`, `transport/`, `application/`, `contexts/`, `bootstrap/` | HTTP adapter and composition root; nine bounded contexts own use cases |
| Shared platform kernel | `apps/api/src/{platform,domain}/` | Store/ports/errors/rate-limit and pure domain rules; no context imports |
| Judge plane | `apps/api/src/executors/`, `workers/sql/`, `packages/judge-*` | Track adapters, out-of-process SQL worker, pure deterministic judge engines |
| Content and problem bank | `content/problems/`, `content/game/` | Manifests and campaign metadata only; no executable runtime code; authoring generators live in `infra/scripts/content/` |
| Delivery and operations | `infra/docker/`, `infra/scripts/{gates,certify,content,ops,local,lib}/`, `.github/workflows/` | Runtime composition, purpose-grouped verification/certification/content/ops tooling, CI gates |
| Verification | `tests/` | Layer-aligned unit, integration, contract, browser and infrastructure tests |

### 2. Partition the judge plane by track under `apps/api/src/executors/`

Each judging track gets its own folder with an `executor.ts` implementation:

- `apps/api/src/executors/algorithm/` — `executor.ts` (orchestration), `case-plan.ts`
  (validated testcase/custom-input preparation), `registration.ts` (attested and dev-local
  executor registration), `gojudge-client.ts` (sandbox transport), `dev-local-sandbox.ts`
  (development-only process runner), `executor-attestation.ts` (algorithm evidence validation),
  `sandbox-contract.ts` (ports/errors).
- `apps/api/src/executors/pattern/` — `executor.ts` (adapter over `packages/judge-patterns/src/`
  modules: `executor.ts`, `local-port.ts`, `gojudge-client.ts`, `preview.ts`, `sandbox-errors.ts`).
- `apps/api/src/executors/sql/` — `executor.ts` (worker adapter), `certificate.ts` (evidence
  validation), `protocol-adapter.ts` (job/identity/result mapping).
- `apps/api/src/executors/sysdesign/` — `executor.ts` (adapter), `startup-attestation.ts`
  (11-check startup self-attestation); the deterministic simulator and primitives live in
  `packages/judge-sysdesign/src/simulator.ts` and `packages/judge-sysdesign/src/simulation-primitives.ts`.

The four historical root files (`algorithm-executor.ts`, `pattern-executor.ts`, `sql-executor.ts`,
`sysdesign-executor.ts`) remain as thin compatibility facades that re-export their track folder.
Existing bootstrap, HTTP route, certification-script and test imports therefore stay stable while the
implementation tree mirrors the problem-type ownership of a LeetCode-style judge service. Each track
keeps its own attestation rules; the pure identity and digest helpers shared across tracks live in
`apps/api/src/platform/execution/evidence-identity.ts`, which SQL and Pattern import directly (algorithm
re-exports the helpers while its callers migrate). No track imports another track's internal module or
root facade, including through re-export; ADR 0009's `executor-track-isolated` rule enforces that and
gives shared dependencies an explicit `platform/` home.

### 3. Enforce the folder topology mechanically

`tests/infra/folder-layout.test.mjs` pins the topology:

- required infrastructure zones exist (client, API layers, judge packages, SQL worker, content bank,
  Docker/scripts, CI workflow, docs and tests);
- every executor track has an `executor.ts`, root executor files are exclusively thin facades, and
  the algorithm helper modules live under `executors/algorithm/` while cross-track helpers live under
  `platform/execution/` (`evidence-identity.ts` is pinned in `PLATFORM_LAYOUT`);
- the legacy flat Hydro-era directories (top-level backend, frontend, problems, services/sql-worker,
  and the pre-standalone API modules directory) are absent;
- web feature directories are non-empty route slices (empty stale directories fail);
- gate documentation paths stay resolvable under the existing doc-link gate.

### 4. Repository-owned CI as part of the infrastructure

`.github/workflows/ci.yml` defines three read-only jobs on `ubuntu-24.04`:

1. **checks** — `npm run build -- --force`, `npm run check`, `npm test`, `npm run test:sql`,
   `npm run content:certify`, `npm run test:sysdesign:golden` (with Python 3.12 and the hashed SQL
   lock file).
2. **browser** — `npm run test:e2e` against real backend + Chromium, with `artifacts/ui` uploaded.
3. **mongo** — `npm run test:mongo` lifecycle and cross-process integration.

All Actions are pinned to immutable commit SHAs, permissions are `contents: read`, credentials are
not persisted, concurrency cancels superseded runs, and no privileged `pull_request_target` trigger is
used. CI success is evidence only for the exact pushed SHA; local/Windows certification and live
Linux/GoJudge/Docker production gates remain separate claims.

### 5. What is borrowed from LeetCode architecture — and what is rejected

Borrowed: layer ownership (client, API gateway/product services, submission/judge plane, data/content
plane, operations), separation of judge adapters from business contexts, problem/content catalogs as
data rather than runtime code, a single documented deployment topology, and CI/CD as part of the
repository.

Rejected for this iteration:

- **Premature microservice split.** The modular monolith stays one deployable with explicit ports
  (ADR 0009). The judge tier already rehearses process isolation (`role=http|worker`) without adding
  network brokers or a second datastore.
- **Split databases.** MongoDB remains authoritative with one owning context per collection; the
  data-ownership gate publishes the future per-service migration list.
- **Copying LeetCode's UI or proprietary services.** Design and feature choices stay CodeNavi's own;
  only the infrastructure layering and folder discipline are referenced.

### 6. One context shape under `apps/api/src/contexts/`

Each of the nine bounded contexts carries `controller/`, `dto/`, `service/`, `repository/` and exactly
one root file, the thin `http.ts` route facade over `controller/`. The historical root modules
(`<context>-context.ts`, `*-service.ts`) were removed once every importer moved to the layered
modules; `identity/controller/cookie.ts` owns the session cookie contract. The `audit` context has the
same `http.ts` facade as the other eight contexts, and every context's root file list is pinned by
`tests/infra/folder-layout.test.mjs`. A future extraction copies one context folder with a known
internal layering instead of rediscovering which files are adapters, use cases or persistence.

### 7. Operations scripts grouped by purpose and content kept data-only

`infra/scripts/` is partitioned into `gates/`, `certify/`, `content/`, `ops/`, `local/` and `lib/`;
no script sits at the scripts root, and `package.json` commands plus docs point at the grouped
paths. The content bank itself (`content/`) holds JSON and Markdown only: catalog builders and
pattern packs moved to `infra/scripts/content/` (and their stale pre-standalone import was replaced
with `apps/api/src/domain/validation.cjs`), so content is read as data and never imported by runtime
source. ADR 0009 enforces that split with the `content-no-runtime-import` boundary rule, and
`tests/infra/folder-layout.test.mjs` rejects executable files under `content/`.

### 8. Worker layers and container assets follow the same folder discipline

The out-of-process SQL judge worker (`workers/sql/src/codenavi_sql/`) is partitioned into
`contracts/` (payload, shared protocol, codec, errors), `grading/comparator.py`,
`execution/` (`policy.py`, `executor.py`, `slots.py`, `drivers/`), `transport/server.py`,
`certification/integration.py` and the root `cli.py` entrypoint. All relative and dynamic
`codenavi_sql.*` imports resolve inside the package, and `tests/infra/folder-layout.test.mjs`
enforces the layer direction (`contracts` ← `grading` ← `execution` ← `transport`/`certification` ←
`cli.py`) and rejects new flat modules.

Docker assets are grouped per service under `infra/docker/`: `compose.yaml` and
`images.lock.json` stay at the root, while `app/` (web image, entrypoints, dispatcher healthcheck,
Mongo URL helper), `gateway/Caddyfile`, `mongo/` (entrypoint/init), `sandbox/` (Dockerfile and
mount config) and `sql/` (worker entrypoint) hold the rest. The same gate resolves every
`dockerfile:`, `COPY infra/docker/...`, container `/app/infra/docker/...` path and compose bind
mount, so a moved asset fails the build instead of a deployment.

### 9. Client shared core partitioned by browser responsibility

`apps/web/src/core/` is a layered shared kernel with no flat files: `state/state.mjs` (client store),
`i18n/{i18n.mjs,strings/game.mjs}` (locale and message catalogs), `ui/{dom,icons,overlay,skin,theme}.mjs`
(browser rendering primitives), `http/{api,poll}.mjs` (same-origin API client and polling) and
`interactions/{shortcuts,palette,tour}.mjs` (keyboard/command/onboarding overlays). Imports only flow
upward (`state` ← `i18n` ← `ui` ← `http` ← `interactions`); only `state/` may reach client domain
rules under `apps/web/src/domain/sysdesign/`. `tests/infra/folder-layout.test.mjs` pins the exact file
groups and rejects missing or backwards imports.

### 10. Backend shared kernel, bootstrap and transport are partitioned too

The shared kernel (`apps/api/src/platform/`) is split by concern: `contracts/` (errors and
cross-context ports), `execution/` (`evidence-identity.ts`, `execution-spec.ts`, `grading-ids.ts`),
`http/` (`request.ts`, `response.ts`, `rate-limit.ts`), `messaging/smtp-mailer.ts`, `observability/`
(`routing.ts`, `logger.ts`, `metrics.ts`, `index.ts`) and the existing `store.ts` facade over `store/`.
Its root contains only `store.ts` and directories.

`apps/api/src/domain/validation.cjs` is a thin public facade over `domain/validation/` concern modules
(`primitives.cjs`, `manifest.cjs`, `projection.cjs`, `lifecycle.cjs`), preserving the exact exported
API while keeping each rule family reviewable on its own.

`apps/api/src/bootstrap/` is split by startup concern: `config/runtime-config.ts`,
`content/{campaign-catalog,problem-seeder}.ts` and `judge/judge-runtime.ts`.
`apps/api/src/transport/openapi.ts` becomes a thin facade over `transport/openapi/`, where helpers,
components and each bounded context's path map live in separate modules composed by
`openapi/index.ts` (the emitted OpenAPI document is byte-identical to the previous monolithic builder).
`tests/infra/folder-layout.test.mjs` pins all three folder contracts; ADR 0009's `platform-leaf` and
`bootstrap-no-transport` rules continue to guard the dependency direction.

## Consequences

- A new judge track adds one folder under `apps/api/src/executors/<track>/` plus a thin root facade
  and a roster registration in `bootstrap/judge/judge-runtime.ts`; no new root-level helper files are
  required.
- Moving from folder to service extraction remains an ADR 0009 operation: copy the track/context
  directory, replace ports with clients, migrate its owned collections. The folder layout now
  matches that extraction boundary on the judge side as well.
- CI adds a hosted verification path for Linux, while `npm run check` still enforces the same static
  gates locally. `docs/infrastructure-map.md` is the human entry point for the complete map.

## Verification

- `npm run build`, `npm run check`, `npm test`
- `npm run test:sql`, `npm run content:certify`, `npm run test:sysdesign:golden`
- `npm run test:e2e`, `npm run test:mongo`
- `node --test tests/infra/folder-layout.test.mjs` (also part of `npm test`): platform zones,
  judge-plane facades, nine-context shape, backend shared-kernel/bootstrap/transport folders,
  web-core layers, SQL worker Python layers, Docker service assets, script groups, data-only
  content, compose path resolution and pinned CI
