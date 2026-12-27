# ADR 0014 - Typed domain facade and strict TypeScript

- Status: accepted
- Date: 2026-12-27
- Extends: ADR 0009 (modular monolith service boundaries)

## Context

The domain layer is deliberately plain CommonJS: `validation.cjs` re-exports
`validation/{primitives,manifest,projection,lifecycle}.cjs`, and the directory also holds
`contest.cjs`, `leaderboard.cjs`, `archive.cjs` and `progression.cjs`. That shape lets the
rules run under a bare node loader, from `.cjs` tests and from CJS-to-CJS requires without a
TypeScript runtime.

The TypeScript side reached those modules through `createRequire(...)`, which is typed
`any`. Two problems followed:

1. **No call site was checked.** Twenty-seven files used facade members with no type help, so
   a renamed or removed member failed at request time, not at build time.
2. **The guard style did not narrow.** The codebase validates with
   `if (!x) domain.fail('CODE', status)`. With an `any` facade the call is not known to be
   `never`, so `x` stayed `undefined`-able. That alone accounted for eight of the fourteen
   errors `tsc --strict` reported (six in `authoring-context`, two in `judging-context`).

Project-wide `strict: false` (root `tsconfig.json` and all five project configs) kept
`strictNullChecks`, `noImplicitAny` and `strictFunctionTypes` off, so these leaks could not be
caught even where a contract existed.

## Decision

1. **One typed bridge.** `apps/api/src/domain/bridge.ts` requires the real modules once and
   types each as `typeof import('./<module>.cjs')`; TypeScript files import the bridge and none
   call `createRequire` for a domain module. `validation` is the default export because every
   caller needs it; `contest`, `leaderboard` and `archive` are named exports.
2. **A declaration per module.** `validation.d.cts`, `contest.d.cts`, `leaderboard.d.cts` and
   `archive.d.cts` state the member list and signatures. The load-bearing property is
   `fail(code, status?): never`: the guard style narrows only because the call cannot return.
   `contestState` returns the closed state set, the payload validators return the exact shape
   the repository stores (the clarification validator is overloaded so `answerOnly: true`
   guarantees `answer` and the question form guarantees `body` plus a resolved `kind`), the
   leaderboard reducer returns the public row shape the API forwards, and only `readManifestZip`
   stays `any` because its parsed JSON is validated by `domain.validateManifest` at the caller.
3. **The declarations are verified, not trusted.** `tests/api/domain-contract.test.ts` compares
   every declared member list with the runtime export keys, asserts each typed view is the same
   object and not a copy, and asserts `ReturnType<DomainRules['fail']>` is `never` so a later
   widening to `void` fails loudly. `tests/infra/folder-layout.test.mjs` pins the declaration
   files and the bridge load/type lines.
4. **`strict: true` in every tsconfig** - root, `apps/api` and all four `packages/*` projects -
   and `npm run check` fails when any project turns it off, so re-opening the hole is an explicit
   edit to a gate rather than a local `@ts-ignore` habit.
5. **Opaque data stays opaque on purpose.** Parameters carrying documents (manifests, records,
   revisions, campaign objects) are declared `unknown`/`any`, while the contracts callers rely on
   are precise: `fail`, `digest`, `tokenHash`, `newLease`, `string`, `isCustomRun`, `mayFinalize`,
   `certificateValid`, `certificateValidForRuntime`, `assertImportPath`, `REVISION_ID_PATTERN` and
   the face constants. The declaration states what is checked instead of pretending everything is.

## Consequences

- Every domain consumer now type-checks against the real contract; the eight narrowing errors
  closed with no `return` after a throwing guard and no `throw` duplication at call sites.
- Enabling strict surfaced six genuine `undefined` assumptions, fixed at the cause: an optional
  content root feeding the campaign projection, a Mongo `deletedCount` that can be absent, a
  forbidden-payload scan indexing a payload typed as an event object, a conditional `Set-Cookie`
  map, `Array.from` on an untyped request field, and `Map.keys().next().value` on an empty map.
- A domain rename now fails `npm run build` and the contract test, not a live request.
- Cost: declarations are hand-maintained and must be touched whenever a module grows. The
  contract test makes that honest; it already caught `own` being declared although
  `validation.cjs` never exported it.
- All five rule modules (`validation`, `contest`, `leaderboard`, `archive`, `progression`) now have
  declarations and one typed bridge; `progression.cjs` was the last increment, and its date
  overloads keep `dayKeyOf`, `weekKeyOf` and `weekWindowOf` non-null for a real instant while
  dynamic record fields stay nullable.
- `apps/web` is a plain `.mjs` client with no tsconfig, so it stays outside `tsc` until it grows
  one. Strict mode here narrows the server surface only; the client is checked by its browser
  suites and layout tests, not by the type checker.
- The next rungs (`exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`) were measured at a
  much larger error count and are deferred until DTOs are generated from a schema, because those
  flags otherwise flag hand-written optional DTO fields rather than real defects.
