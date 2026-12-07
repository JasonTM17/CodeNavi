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
15. `f8610b5 feat(local): bootstrap usable private compose workspace`
16. `d661843 feat(judge): add local algorithm sandbox certification path`
17. `5eda437 fix(judge): resolve workspace links in sandbox certifier`
18. `e49196a fix(judge): build java jars inside sandbox workspace`
19. `85b1e49 fix(judge): map sandbox resource verdict statuses`
20. `0602f38 fix(seed): refresh executor certificates for managed catalog revisions`
21. `7123609 fix(judge): rebuild web runtime before local certification`

All branch commits were rewritten locally before push so author and committer are exactly `Nguyen Tien Son <jasonbmt06@gmail.com>`; tree content is unchanged by that identity correction.

### Validated during implementation

- `npm.cmd run build`: PASS.
- `npm.cmd run check`: PASS, 61 JS + 77 TS + 85 JSON manifests.
- `npm.cmd test`: PASS, 299/299.
- `npm.cmd run test:mongo`: PASS, lifecycle 8/8 and HTTP/app integration 17/17.
- `npm.cmd run test:sql`: PASS, 63/63.
- `npm.cmd run test:e2e`: PASS, browser regression suite plus auth register/persistence/logout/failed-login/login/mobile flow.
- `docker compose --env-file .env -f infra/docker/compose.yaml config`: PASS.
- `docker compose build web`: PASS.
- `docker compose up -d --wait mongo web gateway`: PASS, all healthy.
- Compose probes: `/livez` 200, `/readyz` 200 with Mongo and `devLocal=false`.
- Compose production-like browser auth: register, restart web, login again against durable Mongo: PASS.
- Fresh local bootstrap: 67/67 catalog problems seeded; file-backed `admin@local.test` login works without plaintext secrets in Compose environment.
- Local GoJudge certification: PASS for exact clean commit, runtime image digest, evidence digest, sandbox seccomp/cgroup/symlink protections, 12/12 checked cells, 12/12 custom-run cells, resource/network/environment/case-reset tests, and acknowledged cancellation.
- Compose API execution: cpp reference submission finished `AC` (`ALL_TESTS_MATCH`); python custom Run completed ungraded with expected stdout; idempotent replay returned the original record.

### Baseline before this branch

- Original suite was 291/293 with two Windows backup-guard fixture failures.
- Backup guard fixture PATH issue fixed; full suite result is recorded in `docs/audit/baseline-test-results.md`.

### Explicitly not complete

- Algorithm/SQL execution matrix certification on isolated production Linux runner; local Docker algorithm sandbox certification is complete, but SQL and Design Pattern execution remain uncertified.
- Durable distributed capability registry and remote cleanup reconciliation.
- Full lifecycle state-machine expansion.
- Real email provider/OIDC.
- Contest rating/virtual/team features.
- Multi-replica scaling.

### Review notes

- No mock feature, fake verdict, hardcoded pass, or sandbox degradation was introduced.
- Child agents accidentally created before the user correction were terminated and their output was not used.
