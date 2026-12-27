# ADR 0013 - All-pillar game campaign and code-level star policy

- Status: accepted
- Date: 2026-12-26
- Extends: ADR 0010 (game progression and star semantics), ADR 0009 (modular monolith boundaries)

## Context

ADR 0010 defined one replay-derived progression spine and explicitly left room for the two
remaining pillars: "Adding a pillar's own campaign (algorithm, SQL) extends the manifest and the
starPolicy per pillar; it does not add a second spine."

The content bank now publishes 99 problems across all four tracks (32 algorithms, 32 SQL,
20 system design, 15 design patterns), but the campaign only exposed the 35 system-design and
design-pattern problems. Algorithm and SQL submissions therefore had no stars, no world
progression, and no game-level route even though their judges and catalogs were already wired.

## Decision

1. **One manifest, four pillars.** `infra/scripts/content/content-campaign.mjs` derives
   `content/game/campaign.json` from all four catalogs: 12 worlds, 14 chapters, 99 levels with
   `levelId = problemId` (1..99, already stamped by the content-identity gate). Within each
   pillar the existing catalogs define order; campaign order is system design, design pattern,
   algorithm, SQL so the campaign's first incomplete position stays inside the original
   system-design opening world. World ids encode their order inside a pillar
   (`algo-1-foundations` → `algo-2-advanced`, `sql-1-analytics` → `sql-2-advanced`) because
   `worldUnlocked()` walks `campaign.worlds` in manifest order and gates only worlds of the same
   pillar.
2. **A pillar star policy, no second spine.** `finalize()` keeps writing engine stars for
   system design and the three-star default for accepted design-pattern submits. Accepted
   algorithm and SQL submits (`stdin_stdout`, `function`, `class_sequence`, `sql_query`) record
   `stars = 3`; run purpose, non-AC outcomes and custom runs stay starless. Every projection
   (`/game/map`, `/game/profile`, catalog `bestStars`, weekly leaderboard) still recomputes from
   finished submit records. The public verdict/history DTO keeps its existing star projection
   for the two studio modes only, so contest and workspace verdict badges do not change; the
   code-level game view reads awarded stars back from `/game/map` after an accepted submit.
3. **Hints stay scoped to the two design-studio pillars.** System design and design pattern keep
   the nudge/diagram/solution tiers with the solution-tier one-star cap. `GameContext.openHint`
   rejects unknown levels (`404 LEVEL_NOT_FOUND`) and code levels (`400 HINT_UNSUPPORTED`) so a
   stored solution unlock can never silently cap an algorithm or SQL level that never offered it.
4. **Code levels are playable in the game route.** `renderGameLevelView` adds a third level
   family for algorithm and SQL problems alongside the canvas workbench and pattern studio. It
   renders the statement, a capability-filtered runtime picker, an accessible code editor with
   gutter helpers, Run/Submit through the existing `/runs` and `/game/runs` endpoints, a compact
   verdict panel (verdict, stars, time/memory, reason, sample chips, SQL sample preview) and a
   next-level link on accepted submits. Drafts persist per level and runtime in localStorage and
   the selected runtime survives reload; when no judge capability is registered the level stays
   readable and explains the unavailable runtime instead of enabling a dead submit.
5. **Certification covers the added pillars.** `content-certify.mjs` certifies algorithm levels
   with spec/reference/mutant/starter/testcase gates and SQL levels with manifest, both-dialect
   dataset, reference, mutant and starter gates. Real JavaScript/Python reference execution
   remains pinned by `tests/algorithm/reference-exec.test.ts`; native PostgreSQL/MySQL execution
   remains the job of `certify-local-sql.mjs` and is not claimed by the static campaign gate.

## Consequences

- All four pillars share campaign progress, titles, badges, weekly points and daily run budget;
  a star earned in one pillar never unlocks another pillar's world.
- SQL levels become playable in the game only where the SQL judge capability is registered
  (fail-closed, same as the workspace); dev-local and static maps remain fully readable.
- No new collection, counter or schema migration is introduced; existing collected records stay
  valid and algorithm/SQL AC records written before this change (without `stars`) stay at zero
  stars until resubmitted, which is honest replay semantics rather than a backfill guess.
- `docs/content-authoring.md` documents the additional gates and current certified count.

## Verification

`tests/api/game-projection.test.ts` (99 levels, 12 worlds, per-pillar unlock, algorithm/SQL
records project stars), `tests/api/game-runs.test.ts` (algorithm AC earns 3 stars on the map and
profile, WA/run stay starless, code hints rejected), `tests/infra/content-certify.test.mjs`
(manifest totals and each new gate driven red), `tests/e2e/game-browser.mjs` (four filters, code
level draft reload, live algorithm verdict, SQL level capability disclosure at 1440 and 390 px).
