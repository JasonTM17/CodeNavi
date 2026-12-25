# Baseline Test Results — HEAD `33abcd5`

Environment: Node.js 24.12.0, npm 11.6.2; Python system 3.14.2 with SQL venv 3.12.13; Docker 29.9.1; Go 1.26.5; WSL present; `go-judge` absent from PATH. The post-baseline auth slice is excluded from this baseline.

## Results

| Suite | Command | Result | Detail |
|---|---|---|---|
| Dependency install | `npm ci` | PASS | 0 vulnerabilities |
| Build | `npm run build` (`tsc -b --verbose`) | PASS | TypeScript composite project references |
| Source check | `npm run check` (`infra/scripts/gates/check.mjs`) | PASS | 57 JS, 52 TS, 85 JSON |
| Unit + backend HTTP/seeder | `npm test` (`infra/scripts/gates/test.mjs`) | PASS | 293/293 |
| SQL worker (Python) | `npm run test:sql` | PASS | 63/63 unittest |
| Mongo lifecycle integration | `npm run test:mongo` | PASS | lifecycle 8/8 |
| Mongo HTTP integration | `npm run test:mongo` | PASS | HTTP 16/16 |
| E2E (Chromium) | `npm run test:e2e` | PASS | 50/50, real backend + frontend |
| Patterns live catalog | `npm run test:patterns:live` | NOT_RUN (BLOCKED) | Deliberate fail-closed gate |

## Blocked suite detail

`test:patterns:live` (`node --test tests/patterns/catalog-live.integration.ts`) was **not run**. It is deliberately fail-closed: the local 4-language corpus mode requires `CODENAVI_LOCAL_PATTERN_CERT=1`, and production certification additionally requires `GO_JUDGE_URL` and `P04_PATTERN_MATRIX` attestation (per `docs/architecture.md` and ADR 0007). `go-judge` is absent from PATH in this environment, consistent with this gate remaining closed. This is a designed safety state, not a test failure.

## Interpretation

- Full green baseline across install, build, static check, unit, SQL, Mongo (lifecycle + HTTP), and E2E at HEAD `33abcd5`.
- Outstanding live-evidence gaps (unchanged by this baseline): GoJudge sandbox execution for the algorithm matrix, GoJudge-backed pattern harness certification, and any deployment procedures described in docs that assume Hydro (stale; standalone source is the truth).
