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
| Content and problem bank | `content/problems/`, `content/game/` | Manifests and campaign metadata only; no executable runtime code |
| Delivery and operations | `infra/docker/`, `infra/scripts/`, `.github/workflows/` | Runtime composition, certification/restore/check tooling, CI gates |
| Verification | `tests/` | Layer-aligned unit, integration, contract, browser and infrastructure tests |

### 2. Partition the judge plane by track under `apps/api/src/executors/`

Each judging track gets its own folder with an `executor.ts` implementation:

- `apps/api/src/executors/algorithm/` — `executor.ts` (orchestration), `gojudge-client.ts`
  (sandbox transport), `dev-local-sandbox.ts` (development-only process runner),
  `executor-attestation.ts` (evidence validation), `sandbox-contract.ts` (ports/errors).
- `apps/api/src/executors/pattern/` — `executor.ts`.
- `apps/api/src/executors/sql/` — `executor.ts`.
- `apps/api/src/executors/sysdesign/` — `executor.ts`.

The four historical root files (`algorithm-executor.ts`, `pattern-executor.ts`, `sql-executor.ts`,
`sysdesign-executor.ts`) remain as thin compatibility facades that re-export their track folder.
Existing bootstrap, HTTP route, certification-script and test imports therefore stay stable while the
implementation tree mirrors the problem-type ownership of a LeetCode-style judge service. Shared
attestation lives with the algorithm primitives it validates; pattern and SQL adapters import it
explicitly, so there is no hidden root-level "misc" module.

### 3. Enforce the folder topology mechanically

`tests/infra/folder-layout.test.mjs` pins the topology:

- required infrastructure zones exist (client, API layers, judge packages, SQL worker, content bank,
  Docker/scripts, CI workflow, docs and tests);
- every executor track has an `executor.ts`, root executor files are exclusively thin facades, and
  the algorithm helper modules live under `executors/algorithm/`;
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

## Consequences

- A new judge track adds one folder under `apps/api/src/executors/<track>/` plus a thin root facade
  and a roster registration in `bootstrap/judge-runtime.ts`; no new root-level helper files are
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
- `node --test tests/infra/folder-layout.test.mjs` (also part of `npm test`)
