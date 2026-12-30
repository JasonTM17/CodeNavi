# apps/api — SEALED reference oracle

- status: sealed
- deployed: false
- sealed-on: 2026-12-30
- base-commit: `6c1c4050f`
- production-backend: `apps/server/` (Spring Boot 3.4.5 + Kotlin + PostgreSQL 17)
- delete-after: owner decision
- decision: [ADR 0020](../../docs/adr/0020-legacy-api-sealed-reference.md) — revised path R1

## What this directory is

A **read-only behavioural reference oracle**: Node.js 24 native TypeScript on `node:http`, nine bounded
contexts under `src/contexts/`, the in-process execution pipeline, and the original Mongo/MemoryStore
semantics. It is the executable record of the behaviour the Spring backend reproduces — the place
release audits and API tests compare against, not a service anyone runs for users.

## What is forbidden

- **Any edit under `apps/api/src/`.** The tree is frozen at the base commit above. A fix belongs in
  `apps/server/`, or in the port/oracle packages, never here.
- **Any runtime or deploy dependency.** `apps/server/**`, `apps/web/**`, `packages/**` (non-test),
  `workers/**`, `infra/docker/**` and `content/**` must not import, require, dynamically import or
  resolve `@codenavi/api`. `npm run check` enforces this as the `legacy-api-sealed` rule in
  `infra/scripts/gates/boundaries.mjs`, and `tests/infra/legacy-reference-seal.test.mjs` proves the
  rule fires and stays silent on the live tree.
- **Any deploy claim.** No compose service, image or CI job ships or starts `apps/api`. The stack in
  `infra/docker/compose.yaml` runs the Spring backend; the container workstream removed the legacy
  `infra/docker/app/Dockerfile.web` copy of this directory and its `web-entrypoint.mjs` spawn on
  2026-12-30, so the image no longer contains it either.

## How consumers may use it

Only as an oracle, read-only, from the allowlisted audit surfaces:

| Surface | Use |
|---|---|
| `tests/api/**` | behavioural suites that call `createApp()` and assert the recorded contract |
| `infra/release/**` | release audits that build the reference app in-process to produce evidence |
| `tests/infra/**` | infrastructure tests, including this seal's own regression |

Anything else that needs this behaviour gets it from `apps/server`, from `packages/contracts`
(stable schemas) or from a named audit script under `infra/release/`. Textual references from
`docs/**`, contract metadata and archive records are provenance, not dependencies.

## Exit path (only if the owner chooses deletion)

Two sequential PRs, never one:

1. **Cutover PR** — port the remaining oracle behaviour (`tests/api`, `infra/release`, `tests/infra`
   consumers) onto `apps/server` harnesses or `packages/*` ports, add parity evidence, keep this
   directory on disk and sealed.
2. **Deletion PR** — only after `git grep -l "apps/api" -- ':!docs' ':!plans'` is empty or comment-only
   and CI is green on the cutover PR: delete the directory, the marker, and this seal's gate entry.

The allowlist in `infra/scripts/gates/boundaries.mjs` is the inventory for that migration, so the
deletion is mechanical rather than a re-discovery.
