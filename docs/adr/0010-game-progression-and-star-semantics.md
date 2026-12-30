# ADR 0010 — Game progression is a replay, and hint tiers cap stars

Status: accepted (2026-12-09)
Relates to: ADR 0008 (replay-safe contest projection), ADR 0009 (modular monolith boundaries), ADR 0006 (deterministic system-design simulation)

## Context

The system-design pillar is becoming a game: levels, stars, worlds, titles, badges and a weekly
board. Every one of those is a number a player can chase, so each one is also a number someone can
double-count, cache wrongly, or inflate by replaying a judge callback. The repository already solved
the same class of problem for contest scoreboards in ADR 0008: standings are recomputed from
authoritative finished records instead of being accumulated in counters.

The game adds one thing contests do not have: an irreversible player choice. Opening the solution
tier of a hint must reduce a level to one star for titles and badges, without changing what the
engine decided about the topology.

## Decision

1. **One spine, derived.** All campaign state is a pure function of finished `purpose=submit`
   records plus the campaign manifest, implemented in `apps/api/src/domain/progression.cjs`. There
   are no star counters, no cached standings, and no `progress` collection.
2. **The cap lives in the projection.** `effectiveStars = min(engineStars, 1)` when the solution
   hint tier has been opened for that level. `finalize()` keeps writing the pure engine verdict, so
   account state can never contaminate a function of `(spec, topology, purpose)` - that separation
   is what ADR 0006's replay proof depends on.
3. **Hint unlocks are the only new authoritative fact.** Opening a tier is not reconstructible from
   records, so it is stored. The daily run ledger is stored too, because "re-running a design you
   already ran today is free" needs an identity for the design, not a timestamp bucket.
   Both belong to the `game` context and appear in `DATA_OWNERSHIP` with exactly one owner.
4. **World unlock is a gate, not a lock.** A world opens at 70% of the stars available in the
   worlds before it, computed from `ceil`; the first world is always open, an opened world never
   re-locks, and an unopened world stays readable.
5. **Calendar belongs to Vietnam.** Quota days and weekly board windows are keyed on the Vietnam
   calendar day/ISO week (`Asia/Ho_Chi_Minh`), never on the process timezone or a UTC day, and never
   by reusing the sliding-window rate limiter, which measures a rolling window instead of a day.
6. **The browser mirrors, it does not decide.** There is no bundler and the browser cannot import a
   workspace package, so `tests/spec-models/domain/progression.mjs` re-states the presentation half. Both
   sides are asserted against one shared fixture in `tests/fixtures/progression-vector.json`, and
   `tests/api/progression-parity.test.ts` fails if they diverge.

## Consequences

- Deleting every derived cache and replaying records must reproduce stars, ranks, badges and the
  weekly board byte-for-byte. That is a test, not a hope.
- Titles, badges and the weekly board cannot be "fixed" by editing stored numbers; changing history
  means changing records, which the trust boundary already fences.
- The star cap makes a hint a real cost. It is surfaced before confirmation via
  `hintTierNotice`, so the player is never surprised after the fact.
- Replaying a level the player already solved cannot farm weekly points: weekly scoring counts each
  level once per account per week.
- Adding a pillar's own campaign (algorithm, SQL) extends the manifest and the `starPolicy` per
  pillar; it does not add a second spine.

## Verification

`tests/api/progression.test.ts` (rules and calendar boundaries), `tests/api/progression-parity.test.ts`
(server and browser agree), `tests/api/game-projection.test.ts` (projections over HTTP replay records
rather than sum attempts, and stay deterministic across two calls).
