# ADR 0020 — `apps/api` is a sealed read-only reference oracle, not a deployed backend

- **Status:** `accepted` (2026-12-30)
- **Supersedes:** the plan step "delete `apps/api/` in Phase 6" (revised path R1: seal instead of delete,
  `plans/reports/ak-goal-2026-12-30-v2v3/revised-safe-path.md` in the controller workspace)
- **Related:** ADR 0009 (modular-monolith boundaries), ADR 0015 (Spring Boot on pure PostgreSQL 17)
- **Note on numbering:** ADR 0019 is already the polyglot read-scaling decision, so this record takes
  the next free id.

## Context

`apps/api/` is the original Node.js 24 native TypeScript backend (153 code files, nine bounded
contexts, `node:http`). The production backend is `apps/server/` (Spring Boot 3.4.5 + Kotlin +
PostgreSQL 17, ADR 0015), and `npm run dev`/`start` already boot Spring, not this tree.

The v2 plan called for `git rm -r apps/api` in the same change as the CI/doc/container cutover. That
is not executable today, with evidence at `6c1c4050f`:

| Consumer | Reference count | Why it still needs the tree |
|---|---|---|
| `tests/api/**` | 84 files | behavioural suites call `createApp()` and assert the recorded HTTP/queue contract |
| `infra/release/**` | 33 files | release audits build the reference app in-process to produce evidence |
| `tests/infra/**` | 23 files | infrastructure/oracle comparisons |
| `tests/e2e/**`, `infra/scripts/**`, `tests/contracts/**`, `packages/contracts/**` | 36 | path/provenance references, contract metadata |
| active docs + README | 42 | describe the behaviour and folder map |

The port APIs that would replace the oracle (`validateManifest`, `ACTIVE`, `MemoryStore`,
executors) do **not** exist in `packages/*`. Deleting the directory now would red 766 references,
destroy the behaviour record the Spring backend is being verified against, and remove the only
executable definition of several contracts. It would also make a single unrevertable, unbisectable
commit.

Claiming "one backend" while the directory exists would be false in a different way, so the docs
must state the seal instead of hiding it.

## Decision

`apps/api` stays on disk as a **sealed read-only reference oracle**:

1. **Marker.** `apps/api/SEALED.md` records `status: sealed`, `deployed: false`, `delete-after: owner
   decision`, the freeze date (`2026-12-30`) and base commit (`6c1c4050f`).
2. **No edits.** `apps/api/src/**` is frozen; fixes go to `apps/server` or the port packages.
3. **No runtime or deploy dependency.** `apps/server/**`, `apps/web/**`, `packages/**` (non-test),
   `workers/**`, `infra/docker/**` and `content/**` may not import, `require`, dynamically import or
   resolve `@codenavi/api`.
4. **Oracle allowlist.** `tests/api/**`, `infra/release/**` and `tests/infra/**` may execute the tree
   read-only; `docs/**` may cite it as provenance.
5. **Enforcement.** `infra/scripts/gates/boundaries.mjs` gains the `legacy-api-sealed` check
   (`SEAL_ALLOWLIST`, `SEAL_FORBIDDEN`, `legacySealFindings`, `legacySealScan`), so `npm run check`
   fails on a forbidden import or a missing/dishonest marker. `tests/infra/legacy-reference-seal.test.mjs`
   proves the rule fires on a temporary fixture, stays silent on the live tree, and ignores comment
   mentions. The gate skips itself once `apps/api/src` is gone, so the future deletion PR does not
   have to rewrite it.
6. **Truthful docs.** README, `docs/architecture-current.md` and this ADR say Spring is the
   production backend and `apps/api` is an undeployed oracle.

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| **Delete now** (original plan) | 766 real references, missing port APIs, no parity evidence, one unrevertable commit; reds CI and loses the behaviour oracle |
| **Keep it live** (status quo) | Every reader and new contributor keeps treating it as a second backend; imports can silently creep back between web/server/workers and the oracle |
| **Seal it** (this ADR) | Keeps the oracle and the evidence, makes the real backend unambiguous, and converts deletion into a mechanical, gated, two-PR migration |

## Consequences

**Gained**

- The behaviour oracle survives while Spring parity work continues; no suite loses its reference.
- One production backend is now a checkable statement: a forbidden import fails `npm run check`,
  not a review comment.
- The deletion inventory already exists (allowlist + reference counts), so the eventual removal is
  mechanical and bisectable.

**Cost / accepted debt**

- 153 frozen code files remain in the tree and are still scanned by the boundary/reachability gates.
- The container image no longer ships the directory (`Dockerfile.web` is static-only and `web-entrypoint.mjs`
  is gone as of 2026-12-30, container workstream), so `deployed: false` is now true of the image as well
  as of compose.
- `packages/contracts` still cites `apps/api` paths as handler provenance (`route-snapshot.json`,
  `openapi/codenavi-v1.yaml`); those are data/provenance strings, not imports, and stay until the cutover.
- A contributor who needs oracle behaviour has one extra hop (allowlisted audit surface) instead of a
  free import.

## Exit criteria (deletion, only if the owner chooses it)

1. Cutover PR: remaining oracle consumers under `tests/api`, `infra/release`, `tests/infra` ported to
   `apps/server` harnesses or `packages/*` ports, with parity evidence; `apps/api` still on disk,
   still sealed.
2. Deletion PR, only after `git grep -l "apps/api" -- ':!docs' ':!plans'` is empty or comment-only and
   the cutover PR's CI is green: delete the directory, `apps/api/SEALED.md`, this ADR's enforcement
   entry and the allowlist.

Until then, `status: sealed` and `deployed: false` stay true and enforced.
