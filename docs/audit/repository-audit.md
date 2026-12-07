# Repository audit — CN-AUDIT-001

## Execution mode

User yêu cầu không sinh subagent/child agent trong session này, nên các vai trò audit/implement/review được thực hiện tuần tự trong một session. Ba child sessions tạo nhầm trước đó đã bị hủy và không dùng kết quả.

## Source of truth tại thời điểm audit

- Repository: `JasonTM17/CodeNavi`
- Branch: `refactor/microservices-ready-modules`
- Audit implementation đã hoàn tất qua nhiều commit; hash/identity cuối cùng được ledger cập nhật trong `docs/roadmap/progress.md` sau khi rewrite author đúng quy ước trước khi push.
- Baseline public trước refactor: `33abcd5`
- Runtime máy audit: Windows Server 2022, Node.js `v24.22.2`, npm `11.19.1`, Python `3.13.12`
- Docker: Engine `29.9.2`, server `linux/amd64`, Compose `v5.6.1`
- Shell gotcha: trên Windows phải dùng `npm.cmd`; wrapper `npm` không chạy trực tiếp từ Git Bash.

## Entrypoints

- `backend/src/main.ts`: production/dev server entrypoint, env validation, Mongo/Memory selection, structured startup log, graceful shutdown.
- `backend/src/app.ts`: HTTP composition root và session/security middleware.
- `frontend/src/main.mjs`: SPA boot/router/session lifecycle.
- `services/sql-worker`: Python SQL execution service.
- `infra/scripts/test.mjs`: orchestrator unit/integration suite.

## Dependency graph tổng quát

```text
frontend/src ──fetch──> backend HTTP routes
backend routes ──> ApiRouteContext ──> CodeNaviService facade
CodeNaviService ──> bounded services
bounded services ──> CollectionLike/Store
JudgeOrchestrator ──> Executor ports ──> packages/judge-* / SQL worker adapter
packages/contracts <── backend validation + worker/result sanitizers
```

Không thấy runtime dependency ngược từ contracts/judge packages vào HTTP/session. `MemoryStore` và `MongoStore` cùng implement `Store`; production config cấm Memory fallback khi thiếu Mongo.

## API route inventory

### Core/session

| Method/path | Owner | Auth/permission |
|---|---|---|
| `GET /session` | `app.ts` | guest allowed |
| `POST /dev/role` | `app.ts` | devLocal only, unavailable production |
| `GET /capabilities` | `app.ts` | public capability metadata |
| `GET /leaderboard` | `app.ts`/LeaderboardService | public |

### Identity

| Method/path | Permission |
|---|---|
| `POST /auth/register` | public, rate-limited |
| `POST /auth/login` | public, rate-limited |
| `POST /auth/logout` | signed-in + CSRF |
| `POST /auth/password/change` | signed-in + CSRF, rate-limited |
| `POST /auth/password/reset/request` | public, rate-limited |
| `POST /auth/password/reset/confirm` | public, rate-limited |
| `GET /admin/users` | `manageUsers` |
| `POST /admin/users/:id/suspension` | `manageUsers` |
| `POST /admin/users/:id/role` | `manageUsers` |
| `GET /admin/audit` | `moderate` or `manageUsers` |

### Problems/catalog

| Method/path | Permission |
|---|---|
| `GET /problems` | view |
| `GET /problems/:pid` | problem visibility |
| `POST /problems/:pid/bookmark` | signed-in |

### Authoring/revisions

| Method/path | Permission |
|---|---|
| `POST /authoring/problems` | signed-in author |
| `GET/POST /authoring/problems/:pid/revisions` | owner-author or publisher |
| `POST /authoring/problems/:pid/import` | owner-author or publisher + archive validation |
| `GET /authoring/problems/:pid/revisions/:rid` | owner/publisher |
| `GET /authoring/problems/:pid/revisions/:rid/preview` | owner/publisher |
| `POST /authoring/problems/:pid/revisions/:rid/validate` | author ownership/publish + capability budget |
| `POST /authoring/problems/:pid/revisions/:rid/publish` | `publish` |
| `POST /authoring/problems/:pid/revisions/:rid/archive` | `publish` |
| `GET /authoring/problems/:pid/revisions/:rid/export` | `readProblemData` |

### Submissions/operations

| Method/path | Permission |
|---|---|
| `GET /submissions` | signed-in |
| `POST /submissions` | signed-in `submit` |
| `POST /runs` | signed-in `submit` |
| `GET /submissions/:rid` | owner or `readRecordCode` staff |
| `POST /submissions/:rid/cancel` | owner or staff |
| `POST /admin/submissions/:rid/rejudge` | `rejudge` |
| `GET /admin/operations` | `rejudge` |

### Contests

| Method/path | Permission |
|---|---|
| `GET /contests` | public list filtered by visibility |
| `POST /contests` | `manageContests` or legacy publisher/data-staff combination |
| `GET /contests/:id` | visibility |
| `POST /contests/:id/register` | signed-in learner |
| `GET /contests/:id/scoreboard` | visibility; frozen full board staff/owner only |
| `GET/POST /contests/:id/clarifications` | participant/staff rules in service |
| `POST /contests/:id/clarifications/:cid/answer` | contest manager/owner staff rules |
| `POST /contests/:id/archive` | owner or staff contest permission |

## Submission lifecycle evidence

Implementation nằm ở `modules/submissions/submission-service.ts`, `modules/judging/judge-orchestrator.ts`, `modules/judging/fencing.ts`:

1. parse bằng `@codenavi/contracts`;
2. revision active/published/digest/runtime certificate;
3. operation reservation unique + fingerprint conflict detection;
4. durable record materialization recovery qua `pendingRecord`;
5. deterministic queue ID theo record+generation;
6. CAS claim, lease hash/expiry, sequence increment;
7. heartbeat renew và abort khi mất fence;
8. finalizer fence generation/attempt/lease/expiry/sequence;
9. custom Run input digest-bound, verdict null, score zero;
10. cancellation/rejudge phân biệt logical state và `cleanupPending`.

Regression coverage nằm trong `tests/backend/app.test.ts`, `tests/backend/identity.test.ts`, `tests/infra/sql-adapter.test.ts` và integration suites.

## MemoryStore vs MongoStore

- Cùng interface `Store`/`CollectionLike` và unique-index duplicate code `11000` cho các path chính.
- MemoryStore là test/dev double, không transactional và không chứng minh Mongo concurrency.
- MongoStore dùng Mongo driver thật; `catalogQuery` dùng aggregation/lookup cho catalog + progress.
- Production `loadRuntimeConfig` ném lỗi nếu thiếu Mongo URL.

## Stale docs/license findings

- `docs/architecture.md`, `docs/integration-map.md`, ADR 0001–0005 và `docs/deployment.md` còn mô tả Hydro/native Hydro cũ; đây là stale documentation, không còn đúng source standalone hiện tại.
- `package.json` license là `AGPL-3.0-only`; public deployment cần giữ source obligations và notices. Không thấy proprietary content copied từ LeetCode/HackerRank/Codeforces trong source audit nhanh.
- Problem manifests yêu cầu provenance fields (`license`, `author`, `origin`) trong validation.

## Dead/duplicate logic đáng chú ý

- `backend/src/modules/contest/contest-service.ts` là draft stricter lifecycle model không mount trực tiếp; live behavior nằm ở `live-contest-service.ts`. Cần reconcile hoặc đổi tên rõ experimental.
- `app.ts` vẫn giữ memory guest sessions cho embedding/dev; persistent identity không dùng memory store cho account sessions.
- Một số legacy docs/scripts vẫn dùng danh từ Hydro; không phải runtime dependency.

## Docker/config inventory

- `infra/docker/Dockerfile.web`: Node 24 pinned digest, production env, non-root user.
- `infra/docker/compose.yaml`: gateway/web/mongo + judge profiles sandbox/sql-worker; networks database/control internal.
- Secrets mounted qua Docker secrets: mongo root/app, session key, SQL token.
- `infra/scripts/prepare-local.mjs`: tạo random secrets và `.env`, giữ file cũ.
- Healthcheck web dùng `/healthz`; readiness hiện ping store.

## Kết luận audit

Codebase hiện tại đã chuyển từ mô tả Hydro cũ sang standalone modular monolith. Nền bounded context đã rõ hơn sau refactor, nhưng distributed judge production vẫn chưa hoàn tất vì capability registry và cleanup reconciliation còn process-local/partial.
