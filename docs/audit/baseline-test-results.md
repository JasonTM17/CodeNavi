# Baseline test results

Thời điểm: 2026-12-07, branch `refactor/microservices-ready-modules`. Các số liệu chỉ ghi khi lệnh đã chạy; môi trường không phù hợp được đánh dấu blocked/failed, không giả mạo pass.

## Environment

- Windows Server 2022 shell, Node.js `v24.22.2`, npm `11.19.1`, Python `3.13.12`
- Docker Engine `29.9.2` (`linux/amd64`), Compose `v5.6.1`
- Browser engine trong E2E: Chromium/Edge `156.0.4314.58` qua Playwright

## Results

| Command | Result | Evidence/notes |
|---|---:|---|
| `npm.cmd run build` | PASS | TypeScript project references build completed |
| `npm.cmd run check` | PASS | `Checked 60 JS files, 76 TS files, and 85 JSON manifests.` |
| `npm.cmd test` | PASS 297/297 | full `infra/scripts/test.mjs`; includes fixed backup guard tests |
| `npm.cmd run test:e2e` | PASS | browser suite report 50/50 + auth-flow E2E pass; artifacts in `artifacts/ui/` |
| `npm.cmd run test:sql` | PASS 63/63 | Python unittest discovery against SQL worker source |
| `npm.cmd run test:mongo` | PASS | MongoMemoryServer 7.0.24: lifecycle 8/8 and HTTP/app integration 17/17; trusted fixture executors only |
| `npm.cmd run test:patterns:live` without cert env | EXPECTED FAIL-CLOSED | script exits by design requiring `CODENAVI_LOCAL_PATTERN_CERT=1` |
| `CODENAVI_LOCAL_PATTERN_CERT=1 npm.cmd run test:patterns:live` | FAIL/BLOCKED on this host | all first runtime (`cpp`) executions return `SE PATTERN_EXECUTION_ERROR`; no reference AC counted. Treat as environment/native-runtime unfit, not product certification |
| `docker compose config` | PASS after compose fix | exposed invalid tmpfs syntax before fix |
| `docker compose build web` | PASS | image `codenavi-web` built successfully from pinned Node digest |
| `docker compose up -d --wait mongo web gateway` | PASS | mongo/web/gateway healthy after fixing tmpfs syntax and forcing LF shell scripts |
| production-like Compose browser auth smoke | PASS | register at `/codenavi/signin`, Secure+HttpOnly cookie, restart web, login again against Mongo |

## Original baseline before refactor

Trước branch refactor, `npm test` từng là 291/293 với hai backup-guard failures trên Windows do PATH/process double không chạy. Commit `a80159f` sửa fixture; full suite hiện pass 297/297.

## Important interpretation

- Mongo integration dùng trusted fixture executors; nó chứng minh persistence/fencing/HTTP behavior, không chứng minh contestant code isolation.
- Browser E2E dùng standalone backend thật và seeded catalog thật; không dùng mock API.
- Pattern live failure không bị che giấy. Nó cho thấy cần Linux/native runner phù hợp trước khi tuyên bố production certification cho Design Pattern 4-runtime corpus.
