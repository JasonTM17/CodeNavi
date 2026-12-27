# Authoring a campaign level

Engineering doc. The player-facing copy stays Vietnamese; this file describes the pipeline an
author (human or agent) runs so a level can never ship in a state the game cannot grade.

## Where content lives

| Path | Role |
|---|---|
| `content/problems/system-design/<NN-slug>/problem.json` | the graded level: statement, `systemDesign` spec, starter, reference, mutants (example: `content/problems/system-design/01-viral-blog-launch/problem.json`) |
| `content/problems/design-patterns/<NN-slug>/problem.json` | same shape for the pattern pillar (example: `content/problems/design-patterns/01-factory-method-logistics/problem.json`) |
| `content/problems/algorithms/<NN-slug>/problem.json` | algorithm campaign level: `algorithm` spec, 4-runtime starter/reference/mutants, testcases (example: `content/problems/algorithms/01-warehouse-totals/problem.json`) |
| `content/problems/sql/<NN-slug>/manifest.json` | SQL campaign level: PostgreSQL/MySQL starter/reference/mutants, per-dialect datasets (example: `content/problems/sql/01-paid-orders/manifest.json`) |
| `content/problems/*/catalog.json` | authoritative `problemId` per slug (stamped so insertion never renumbers) |
| `content/game/campaign.json` | generated roll-up across all four pillars: 12 worlds, 14 chapters, 99 levels, bosses, topics, budgets |
| `content/game/topics.json` | topic verdicts (`SIMULABLE` / `PARTIAL` / `NOT-SIMULABLE`) |
| `docs/system-design-capability-ledger.md` | why each verdict is what it is, with engine line citations |

`content/` is data only: JSON and Markdown, no code and no runtime import, per ADR 0009
(`content-no-runtime-import`). Authoring tools live under `infra/scripts/content/`:
`algorithms/build_catalog.py`, `sql/generate_catalog.py`, `design-patterns/build_catalog.mjs` with
its `packs/`, `content-campaign.mjs` and `content-certify.mjs`. The `content/` folder contract is
pinned by `tests/infra/folder-layout.test.mjs`.

## The loop

1. **Pick a topic that exists in `content/game/topics.json`.** If the lesson is
   `NOT-SIMULABLE` (index tuning, circuit breaker, streaming TTFT, context compaction, tool
   timeout, least privilege, human-in-the-loop), write it as reading material in the level README
   and do not attach it as a graded `topics` entry — the `capability` gate refuses otherwise.
2. **Scaffold the level:**
   `node infra/scripts/content/content-campaign.mjs` (or `npm run content:campaign`) regenerates the manifest from the catalogs; new
   directories that are not in a catalog appear only after you add them there with a fresh
   `problemId` above the stamped maximum. The per-track builders (`npm run content:build:algorithms`,
   `content:build:sql`, `content:build:patterns`) regenerate problem files and catalogs while preserving
   every existing `problemId` stamp and allocating new slugs above the global maximum; their files are
   written as UTF-8 on every platform.
3. **Author the four parts the gate inspects:** a `referenceSolutions.sysdesign_sim` topology that
   earns three stars, a `starterCode.sysdesign_sim` that visibly fails, at least three
   `mutantSolutions.sysdesign_sim` that each fail, and `sla` thresholds with
   `0 < gold < silver < hard`.
4. **Certify:**
   ```
   npm run content:certify
   ```
   which first asserts the committed manifest equals what the generator derives
   (`CAMPAIGN_OK ... check=stale-free`) and then runs the seven system-design gates per level:

   | Gate | Fails when |
   |---|---|
   | `ref-ac-3star` | the reference topology is not `AC` with exactly 3 stars |
   | `starter-crash` | the starter does not fail |
   | `mutants-fail` | fewer than three mutants, or a mutant passes |
   | `thresholds-monotonic` | star thresholds are not `0 < gold < silver < hard` |
   | `digest-stable` | two runs of the same topology disagree |
   | `privacy` | a hidden wave id appears in a `run`-purpose preview |
   | `capability` | a topic is unknown or `NOT-SIMULABLE` |

   Algorithm levels run five payload gates (`spec-valid`, `reference-present`,
   `mutants-present`, `starter-present`, `testcases-present`); SQL levels run five static gates
   (`manifest-valid`, `dialects-present`, `reference-present`, `mutants-present`,
   `starter-present`). Executing every JavaScript/Python algorithm reference and mutant is
   covered by `tests/algorithm/reference-exec.test.ts`; native PostgreSQL/MySQL SQL certification
   remains `npm run certify:sql:local` and is not claimed by this static gate.

   Current status on the tree: `CONTENT_CERTIFIED levels=99 certified=99 drafts=0
   partialTopicWarnings=9 failures=0`.
5. **Check the engine still agrees with itself:**
   `npm run test:sysdesign:golden` (frozen decisions) and `npm run oracle:sysdesign` (an
   independent cost model must exhibit a witness at every published threshold).

## Why the gates are automated and not editorial

The game publishes a monthly cost per star. If a threshold is unreachable, players correctly
conclude the scoring is arbitrary; if a mutant passes, a wrong design earns stars. Both are
silent failures a reviewer will miss and a gate will not. `tests/infra/content-certify.test.mjs`
drives each gate red on a synthetic level, so deleting or weakening one turns the build red
instead of quietly widening what counts as correct.

## Known gap

Every published system-design level currently certifies its cheapest witness below the **gold**
threshold, so 2-star and 1-star tiers are reachable in theory but never chosen in practice. Before
the campaign grows (Phase 8), each chapter needs at least one level whose only AC witness sits at
silver or hard; otherwise the star tiers are decoration rather than a decision.
