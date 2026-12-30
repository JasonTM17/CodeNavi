# CodeNavi API contract v1 — current standalone server

> **Trạng thái (2026-12-30, ADR 0020):** production phục vụ contract này từ `apps/server` (Spring MVC
> controller theo module, base path `/codenavi/api/v1`). Mô tả Node bên dưới là của **sealed reference
> oracle** trong `apps/api` — cây chỉ đọc, không deploy, không import bởi runtime zone
> (`apps/api/SEALED.md`); đường dẫn `apps/api/src/**` vì vậy là oracle, không phải tier đang chạy.

Nguồn chuẩn HTTP là `apps/api/src/app.ts`, `apps/api/src/transport/api-context.ts` và các `contexts/<name>/controller/`; use case nằm ở `service/`, persistence nằm ở `repository/`, còn `apps/api/src/application/codenavi-service.ts` là composition root nối repository/port. Base path: `/codenavi/api/v1`. JSON mutations yêu cầu session hợp lệ, same-origin/CSRF policy và pass route rate limits; lỗi domain trả `{error:{code,requestId?}}` với HTTP status tương ứng và header `X-Request-Id` để correlation.

## Layered code map

- `controller/`: HTTP adapter, authorization transport và compensation ordering; chỉ `http.ts` hoặc `controller/` được import transport contract.
- `dto/`: map request/response và validate shape ở boundary; không sở hữu collection.
- `service/`: use case và domain rules; không tạo collection hoặc thực hiện persistence query.
- `repository/`: owner duy nhất của collection construction và persistence query trong context.
- Mỗi context root chỉ có `http.ts` là thin façade re-export từ `controller/`; không còn root `*-service.ts`/`*-context.ts` façade. Audit là context HTTP read-only (`GET /admin/audit`) với đủ controller/DTO/service/repository; write path vẫn append-only.
- Judging nhận persistence qua narrow `JudgingRecordStore`; composition root nối adapter `SubmissionRecordStore` thuộc submission, không truyền raw record/operation collection.

## Session/auth

| Method/path | Contract |
|---|---|
| `GET /session` | Trả trạng thái phiên/user hiện tại hoặc unauthenticated projection. |
| `POST /auth/register` | Tạo local account; username/password validate ở server, `displayName`/`email` optional; trả session user khi thành công. |
| `POST /auth/login` | Đăng nhập, tạo server-side session cookie `codenavi_sid`. |
| `POST /auth/logout` | Hủy session hiện tại. |
| `POST /auth/password/change` | Đổi password sau khi xác thực password hiện tại; rotate/invalidate theo AuthService. |
| `POST /auth/password/forgot` | Public; body đúng `{username}`; response uniform `200 {ok:true}` cho cả user tồn tại/không (chống enumeration). Rate limit 5/60s/IP. Token reset chỉ được tạo khi có delivery hook hoặc dev-local outbox — fail-closed khi không có kênh giao. |
| `POST /auth/password/reset` | Public; body đúng `{token,password}`. Token là 64-hex single-use, lưu HMAC-hash, hết hạn 30 phút, token cũ bị vô hiệu khi phát hành token mới. Thành công thu hồi toàn bộ session của user. Lỗi uniform `400 INVALID_RESET_TOKEN` cho malformed/used/expired/unknown. Rate limit 10/60s/IP. |
| `POST /admin/users/:uid/status` | Staff-only (`rejudge`); body `{status}` hoặc `{status,reason}` với `reason` non-empty ≤200 chars, không control characters. `status` ∈ `active|suspended`; suspension thu hồi mọi session và chặn login. Self-targeting `409 CANNOT_SUSPEND_SELF`, admin target `409 ADMIN_STATUS_IMMUTABLE`, transition lưu CAS với `409 USER_STATUS_CONFLICT`. Success và denial đều audit logged (`admin.user.status` / `admin.user.status.denied`). |
| `POST /auth/email/update` | Signed-in; body đúng `{email}`; validate format, lowercase, cập nhật email và xóa trạng thái verified cũ. Rate limit 10/60s/user. |
| `POST /auth/email/verify/request` | Signed-in; body rỗng; phát hành token verify 24h single-use cho email hiện tại, vô hiệu token cũ chưa dùng. `deliverable:false` khi chưa có email hoặc không có kênh giao — fail-closed. Rate limit 5/60s/user. |
| `GET /auth/email/status` | Signed-in; trả `{email, verified}` của chính user — không lộ thông tin user khác. |
| `POST /auth/email/verify` | Public; body đúng `{token}`; token 64-hex HMAC-hashed single-use, bound với đúng email lúc phát hành — đổi email sau phát hành làm token mất hiệu lực. Lỗi uniform `400 INVALID_VERIFICATION_TOKEN`. Rate limit 10/60s/IP. |
| `GET /auth/oidc/:provider/start` | Bắt đầu authorization-code flow với PKCE (S256); `302` tới authorize URL của provider. `404 OIDC_PROVIDER_UNKNOWN` khi provider chưa cấu hình — fail-closed. Rate limit 20/60s/IP. |
| `GET /auth/oidc/:provider/callback` | Consume single-use state (HMAC-keyed, TTL 10 phút), trao đổi code có PKCE verifier, validate RS256 `id_token` (exact issuer, audience chứa clientId, exp leeway 60s, exact nonce, signature verify qua JWKS cache 1h). Link/provision account qua `codenavi.auth.externals` (username `u<uid>` tự sinh, external-only không có password). Thành công: `302 /codenavi/account` + session cookie mới. Thất bại: `302 /codenavi/account?authError=<code>` — không lộ chi tiết ra ngoài. Rate limit 20/60s/IP. |
| `POST /dev/role` | Chỉ development/test khi được cấu hình; không phải production contract. |
| `GET /dev/outbox` | Chỉ dev-local; `404` ở mọi mode khác. Trả password-reset và email-verification tokens đã phát hành trong process — không phải production contract. |

## Catalog và learner APIs

| Method/path | Contract |
|---|---|
| `GET /capabilities` | Danh sách executor capabilities đã đăng ký/verified trong shared registry (`codenavi.executor.capabilities`), không phải theo từng process. Không bật capability từ client. |
| `GET /problems` | Catalog page có filter/search/mode/progress; projection public, không hidden content. Input `tag` được trim và so khớp exact toàn bộ stored label không phân biệt hoa/thường; stored label không được trim ngầm, ký tự regex trong tag là literal. |
| `GET /problems/:problemId` | Public problem detail của published revision; owner/staff có quyền riêng theo projection. |
| `POST /problems/:problemId/bookmark` | Toggle bookmark cho user hiện tại. |
| `GET /submissions` | History phân trang của user; chỉ metadata/public projection. |
| `POST /submissions` | Tạo submit graded. Body gồm `problemId`, `revisionId`, `runtimeId`, `source`, `idempotencyKey`. |
| `POST /runs` | Tạo run không graded cùng shape submit; SQL/System Design/Pattern áp public-only sanitizer. Custom algorithm run cần `customInput` và capability certified riêng. |
| `GET /submissions/:recordId` | Detail record theo owner/staff authorization; hidden rows/source/lease/diagnostics bị redact theo quyền. |
| `POST /submissions/:recordId/cancel` | Cancel active attempt; stale generation/attempt bị fence. |
| `POST /admin/submissions/:recordId/rejudge` | Staff-only rejudge; bị chặn khi `cleanupPending` chưa clear. |
| `GET /admin/operations` | Operational inventory/drain state cho staff; dùng cho backup/restore safeguards. |

Catalog tag semantics được giữ giống nhau ở browser helper, `MemoryStore` và `MongoStore` (chỉ trim input, case-insensitive exact match trên stored label, regex characters literal). Regression phủ cả browser helper, service boundary, MemoryStore, MongoStore và Chromium tại `tests/api/catalog-filter.test.ts`, `tests/api/app-mongo.integration.ts`, `tests/e2e/catalog-browser.mjs`.

Submission admission dùng two-tier Mongo-backed lease locks trong `codenavi.admission.locks` (`admission:user:<domain>:<uid>` trước `admission:global`, jittered exponential backoff). Same-user idempotent replay và `USER_QUEUE_QUOTA_EXCEEDED` không contend lên global lock. Các lỗi liên quan gồm `USER_QUEUE_QUOTA_EXCEEDED`/`QUEUE_OVERLOADED` 429, `ADMISSION_LOCK_TIMEOUT`/`ADMISSION_LOCK_LOST` 503. Cùng idempotency key và payload replay cùng record; đổi payload trả `IDEMPOTENCY_CONFLICT` 409. Record execution lifecycle dùng generation/attempt/lease/sequence fencing.

## Game campaign

| Method/path | Contract |
|---|---|
| `GET /game/profile` | Signed-in; trả daily run budget (`runLimit` theo `rules.dailyRunQuota` manifest, mặc định 100), `runsUsed`, `rankProgress`, `badges` (gồm huy hiệu world/boss/topic) và `worlds[].unlocked` monotonic của user hiện tại. |
| `GET /game/map` | Trả campaign map/level projection 4 trụ cột cho user hiện tại từ campaign manifest và catalog; mỗi level có `stars` (sau cap hint) và `engineStars` (sao engine thô), mở world không bao giờ tự khoá lại sau khi mở hint. |
| `GET /game/weekly` | Public như `/game/map`; bảng xếp hạng tuần ISO theo lịch `Asia/Ho_Chi_Minh` tính từ finished `purpose=submit` verdict AC: mỗi màn tính một lần theo max stars trong tuần, cộng bonus màn boss, rank đồng điểm theo thứ hạng chuẩn, kèm `window`, `totalPlayers`, `entries` (top 50 kèm `displayName`, `isMe`) và `viewer` của user hiện tại (`null` nếu guest hoặc chưa có điểm tuần). |
| `POST /game/runs` | Signed-in với submit permission và verified email; body gồm `levelId`, `revisionId`, `runtimeId`, `topology`, `idempotencyKey`. Format từng trường kiểm ngay ở DTO, sau `requireVerifiedEmail` kiểm đủ trường bắt buộc rồi mới `authorizeProblem` và reserve budget; authorization chạy trước khi tạo hold nên 403/404 không để lại row tính budget. Budget theo ngày VN nhận diện thiết kế theo `(levelId, canonical JSON topology digest)` — mỗi màn có danh tính riêng, cùng topology ở cùng màn chạy lại miễn phí; mỗi request giữ ref hold riêng gắn với submit idempotency key (`holdKeys.<token>` = key hash) và chỉ hoàn đúng ref của request đó khi thất bại. Đối soát với admission evidence trong `codenavi.operations`: key đã được `/submissions` (non-game) admit bị từ chối `409 IDEMPOTENCY_CONFLICT` khi gọi `/game/runs` (key không dùng chung game/non-game); replay cùng key game trả `counted:false` và không tính ngày mới, kể cả qua nửa đêm VN; nếu evidence trỏ tới quota unit khác thì hold trùng được nhả và response `quota.counted:false`. Commit/admission reconciliation chỉ settle giữ unit đã tính kèm `recordId` (khôi phục row settled `refs:0` nếu hold đã bị sweep); success trả `202` với response projection và `quota: {counted, runsUsed, limit}`. |
| `POST /game/hints` | Signed-in với verified email; body `{levelId,tier}` (`nudge`/`diagram`/`solution`); DTO kiểm format/field trước, sau verified email và rate limit riêng thì membership tier được kiểm trước problem authorization (`INVALID_HINT_TIER` 400). Hint yêu cầu `authorizeProblem`: level ẩn/không truy cập/không tồn tại trả `404 LEVEL_NOT_FOUND` (mã `PROBLEM_NOT_FOUND` của problem được map), level hiển thị nhưng chưa có active revision trả `404 PROBLEM_NOT_PUBLISHED`, màn code/SQL đã qua authorization trả `HINT_UNSUPPORTED` 400; mọi từ chối không ghi unlock hay audit. Mở hint bằng upsert nguyên tử trên unique index nên gọi đồng thời cũng chỉ mở một lần (`opened: true` đúng một lượt, audit `game.hint.open` khi mở mới) và trả thêm `stars`/`totalStars` sau khi áp cap. |

## Contests và leaderboard

| Method/path | Contract |
|---|---|
| `GET /contests` / `POST /contests` | List/create contest metadata; create yêu cầu quyền phù hợp. Mọi contest trong list/detail mang `serverNow` — đúng thời điểm API quyết `state`, để client đếm ngược theo đồng hồ máy chủ chứ không theo đồng hồ thiết bị. |
| `GET /contests/:id` | Contest detail public/authorized, kèm `serverNow` và danh sách problem khả dụng. |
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

- `GET /codenavi/api/v1/openapi.json`: OpenAPI 3.1.0 contract document covering all HTTP routes, security schemes, and core schemas.
- `GET /healthz`: process liveness.
- `GET /readyz`: 200 `{ok,store,draining,uptimeSec,capabilities}` khi store ping được; 503 `SHUTTING_DOWN` khi đang graceful shutdown, `STORE_NOT_READY` khi dependency mất, hoặc `CAPABILITIES_EMPTY` khi truyền `?strict=1` mà không có capability live.
- `GET /metrics`: Prometheus exposition v0.0.4 (fail-closed: yêu cầu `Authorization: Bearer <CODENAVI_METRICS_TOKEN>` khi cấu hình token; cho phép không token chỉ trong `devLocal`, ngoài `devLocal` trả 404 khi chưa cấu hình token).
- Static frontend và SPA routes nằm ngoài contract JSON này.

## Non-goals và gates còn lại

Contract này không claim Linux GoJudge/production SQL isolation, multi-process dispatcher, strict distributed quota ledger, staging deploy hay full production identity. Các gate đó được theo dõi trong `docs/roadmap/progress.md` và `docs/audit/technical-debt.md`.
