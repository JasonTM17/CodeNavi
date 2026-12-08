# CodeNavi API contract v1 — current standalone server

Nguồn chuẩn là `apps/api/src/app.ts` và `apps/api/src/application/codenavi-service.ts`. Base path: `/codenavi/api/v1`. JSON mutations yêu cầu session hợp lệ, same-origin/CSRF policy và pass route rate limits; lỗi domain trả `{error:{code,message}}` với HTTP status tương ứng.

## Session/auth

| Method/path | Contract |
|---|---|
| `GET /session` | Trả trạng thái phiên/user hiện tại hoặc unauthenticated projection. |
| `POST /auth/register` | Tạo local account; username/password validate ở server; trả session user khi thành công. |
| `POST /auth/login` | Đăng nhập, tạo server-side session cookie `codenavi_sid`. |
| `POST /auth/logout` | Hủy session hiện tại. |
| `POST /auth/password/change` | Đổi password sau khi xác thực password hiện tại; rotate/invalidate theo AuthService. |
| `POST /dev/role` | Chỉ development/test khi được cấu hình; không phải production contract. |

## Catalog và learner APIs

| Method/path | Contract |
|---|---|
| `GET /capabilities` | Danh sách executor capabilities đã đăng ký/verified trong shared registry (`codenavi.executor.capabilities`), không phải theo từng process. Không bật capability từ client. |
| `GET /problems` | Catalog page có filter/search/mode/progress; projection public, không hidden content. |
| `GET /problems/:problemId` | Public problem detail của published revision; owner/staff có quyền riêng theo projection. |
| `POST /problems/:problemId/bookmark` | Toggle bookmark cho user hiện tại. |
| `GET /submissions` | History phân trang của user; chỉ metadata/public projection. |
| `POST /submissions` | Tạo submit graded. Body gồm `problemId`, `revisionId`, `runtimeId`, `source`, `idempotencyKey`. |
| `POST /runs` | Tạo run không graded cùng shape submit; SQL/System Design/Pattern áp public-only sanitizer. Custom algorithm run cần `customInput` và capability certified riêng. |
| `GET /submissions/:recordId` | Detail record theo owner/staff authorization; hidden rows/source/lease/diagnostics bị redact theo quyền. |
| `POST /submissions/:recordId/cancel` | Cancel active attempt; stale generation/attempt bị fence. |
| `POST /admin/submissions/:recordId/rejudge` | Staff-only rejudge; bị chặn khi `cleanupPending` chưa clear. |
| `GET /admin/operations` | Operational inventory/drain state cho staff; dùng cho backup/restore safeguards. |

Submission admission dùng Mongo-backed global lease lock. Các lỗi liên quan gồm `USER_QUEUE_QUOTA_EXCEEDED`/`QUEUE_OVERLOADED` 429, `ADMISSION_LOCK_TIMEOUT`/`ADMISSION_LOCK_LOST` 503. Cùng idempotency key và payload replay cùng record; đổi payload trả `IDEMPOTENCY_CONFLICT` 409. Record execution lifecycle dùng generation/attempt/lease/sequence fencing.

## Contests và leaderboard

| Method/path | Contract |
|---|---|
| `GET /contests` / `POST /contests` | List/create contest metadata; create yêu cầu quyền phù hợp. |
| `GET /contests/:id` | Contest detail public/authorized. |
| `POST /contests/:id/register` | Registration idempotent; concurrent duplicate registration tạo đúng một row. |
| `GET /contests/:id/scoreboard` | Projection recompute từ finished submit records, có cutoff/freeze rules. |
| `GET|POST /contests/:id/clarifications` | List/create clarification theo quyền contest. |
| `POST /contests/:id/clarifications/:cid/answer` | Staff answer clarification. |
| `POST /contests/:id/archive` | Archive contest theo quyền. |
| `GET /leaderboard` | Practice leaderboard projection từ finished submit records. |

## Authoring

| Method/path | Contract |
|---|---|
| `POST /authoring/problems` | Tạo problem authoring document theo quyền. |
| `GET /authoring/problems/:problemId/revisions` | Revision metadata pagination keyset `(createdAt desc,_id desc)`, tối đa 100/page. |
| `POST /authoring/problems/:problemId/revisions` | Tạo immutable draft revision từ manifest đã validate envelope. |
| `POST /authoring/problems/:problemId/import` | Import bounded single-file JSON manifest thành draft. |
| `GET /authoring/problems/:problemId/revisions/:revisionId` | Private full revision read; audit logged. |
| `GET .../revisions/:revisionId/preview` | Public preview projection của revision. |
| `POST .../revisions/:revisionId/validate` | Validate draft bằng reference/mutant journey; concurrent/orphan validation trả `VALIDATION_STILL_ACTIVE` khi active. |
| `POST .../revisions/:revisionId/publish` | Publish validated revision dưới publication lock/certificate rules. |
| `POST .../revisions/:revisionId/archive` | Archive revision theo quyền. |
| `GET .../revisions/:revisionId/export` | Export public projection; `?full=true` yêu cầu quyền đọc private data và audit logged. |

Manifest theo mode phải qua `@codenavi/contracts` validation. Hidden testcases/waves/Phase C probes chỉ xuất hiện trong private authoring surface được phép; learner/public projection phải strip hoặc bound output.

## System endpoints ngoài API namespace

- `GET /healthz`: process liveness.
- `GET /readyz`: 200 khi store ping được; 503 `STORE_NOT_READY` khi dependency mất.
- Static frontend và SPA routes nằm ngoài contract JSON này.

## Non-goals và gates còn lại

Contract này không claim Linux GoJudge/production SQL isolation, multi-process dispatcher, strict distributed quota ledger, staging deploy hay full production identity. Các gate đó được theo dõi trong `docs/roadmap/progress.md` và `docs/audit/technical-debt.md`.
