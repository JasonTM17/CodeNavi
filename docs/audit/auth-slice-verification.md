# Auth Slice Verification Evidence

Date: 2026-12-07. Base commit before the slice: `33abcd5` on `main`. Scope is the uncommitted-then-local
auth/session/production-hardening working tree reviewed for the first focused commit.

Completion rung claimed: **R1 verified change locally**. This is not R2/R3 because no CI run on a pushed
exact SHA, no staging deployment, no backup/restore drill, and no production smoke has been performed.

## Final gate results on the slice

| Gate | Result | Evidence |
| --- | --- | --- |
| `npm run build` | PASS | TypeScript project references build, exit 0 |
| `npm run check` | PASS | 59 JS, 55 TS, 85 JSON files checked |
| `npm test` | PASS | 297/297 tests |
| `npm run test:sql` | PASS | 63/63 Python SQL worker tests |
| `npm run test:mongo` | PASS | lifecycle 8/8, Mongo auth 2/2, HTTP fixture 16/16; `PLATFORM_LIFECYCLE_HTTP_PASSED` |
| `npm run test:e2e` | PASS | Chromium browser report 51/51, including real `/account` register, password rotation, login, logout, desktop and 390px checks |
| `.cache/auth-ui-smoke.mjs` | PASS | `AUTH_UI_SMOKE_PASS`; register returned HTTP 201 |
| Production boot guard drill | PASS as expected failure | `CODENAVI_ENV=production` without Mongo URL exits with `Production requires CODENAVI_MONGO_URL` |
| `npm run test:patterns:live` | NOT_RUN / BLOCKED | Deliberate fail-closed gate: requires explicit local certification opt-in or GoJudge attestation |

## Focused auth evidence

- Register/login/logout/password-change regression passes in `tests/backend/auth.test.ts`.
- Store-backed session survives application restart with a stable configured secret in MemoryStore coverage.
- Real Mongo proof passes in `tests/backend/auth-mongo.integration.ts`:
  - login state survives a full Mongo client/store restart;
  - `codenavi.auth.sessions` has TTL index `{expiresAt:1}` with `expireAfterSeconds:0`;
  - eight concurrent registrations allocate eight unique uids.
- CSRF is enforced by `domain.assertSameOrigin` for POSTs using JSON content type, exact token match,
  same-host Origin/Referer, and `sec-fetch-site` rejection; existing CSRF regression remains green.
- Browser flow uses the real non-devLocal backend for `/account`, not a route mock.

## Independent review evidence

Mistral Vibe CLI was used as a read-only lead reviewer. The first review returned BLOCK with concrete
findings; those findings were repaired. A final frozen-diff review of the post-repair snapshot returned
**ACCEPT for a local R1 commit**, with only medium/low residual items (fixed 7-day expiry UX, opportunistic
purge timing, bootstrap-admin no-op note, and an unreachable missing-`lastSeenAt` latent case). CSRF token
comparison was outside that reviewer's provided file scope but was verified directly in
`backend/src/domain/validation.cjs` and by regression tests. Agent output was treated as evidence and
material claims were verified directly through tests/source.

## Explicit non-claims

- This is not complete production identity: email verification, reset tokens, suspension administration,
  OAuth/OIDC, and the full seven-role matrix remain missing.
- This does not certify GoJudge, Linux sandboxing, SQL container isolation, distributed workers, or
  production deployment.
- The main HTTP fixture in `mongo-integration.mjs` still uses MemoryStore; true Mongo evidence in this slice
  is lifecycle plus the new auth integration. See TD-005.
