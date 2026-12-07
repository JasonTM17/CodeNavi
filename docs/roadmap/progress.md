# Progress ledger

## 2026-12-07 — microservices-ready foundation session

Execution mode: single-session sequential implementation because user explicitly forbade child/subagents.

### Completed implementation commits

1. `002d9ee refactor(backend): extract bounded context services`
2. `3e02224 refactor(backend): split submission and judge orchestration`
3. `a98c756 refactor(backend): assign API routes to bounded contexts`
4. `3e7da29 feat(identity): add persistent account authentication`
5. `43b4ca3 feat(frontend): add account authentication flow`
6. `95c8d23 hardening(http): add production security headers and probes`
7. `a997ed9 test(infra): fix backup guard doubles on Windows`
8. `7280be7 test(e2e): verify account authentication flow`
9. `53f45f8 feat(identity): add governed operational roles`
10. `14c0d29 refactor(core): isolate revision and audit boundaries`
11. `e3ed4f0 hardening(probes): bind readiness to store health`
12. `b59d631 test(mongo): preserve operation crash injection seam`
13. `cebd010 fix(deploy): make fresh compose startup operable`
14. `f3c0e7e feat(audit): expose governed operational audit trail`

All branch commits were rewritten locally before push so author and committer are exactly `Nguyen Tien Son <jasonbmt06@gmail.com>`; tree content is unchanged by that identity correction.

### Validated during implementation

- `npm.cmd run build`: PASS.
- `npm.cmd run check`: PASS, 60 JS + 77 TS + 85 JSON manifests.
- `npm.cmd test`: PASS, 297/297.
- `npm.cmd run test:mongo`: PASS, lifecycle 8/8 and HTTP/app integration 17/17.
- `npm.cmd run test:sql`: PASS, 63/63.
- `npm.cmd run test:e2e`: PASS, browser regression suite plus auth register/persistence/logout/failed-login/login/mobile flow.
- `docker compose --env-file .env -f infra/docker/compose.yaml config`: PASS.
- `docker compose build web`: PASS.
- `docker compose up -d --wait mongo web gateway`: PASS, all healthy.
- Compose probes: `/livez` 200, `/readyz` 200 with Mongo and `devLocal=false`.
- Compose production-like browser auth: register, restart web, login again against durable Mongo: PASS.

### Baseline before this branch

- Original suite was 291/293 with two Windows backup-guard fixture failures.
- Backup guard fixture PATH issue fixed; full suite result is recorded in `docs/audit/baseline-test-results.md`.

### Explicitly not complete

- Native algorithm/SQL execution matrix certification on isolated Linux runner.
- Durable distributed capability registry and remote cleanup reconciliation.
- Full lifecycle state-machine expansion.
- Real email provider/OIDC.
- Contest rating/virtual/team features.
- Multi-replica scaling.

### Review notes

- No mock feature, fake verdict, hardcoded pass, or sandbox degradation was introduced.
- Child agents accidentally created before the user correction were terminated and their output was not used.
