# Kiến trúc hiện hành CodeNavi

Cập nhật tại nhánh `refactor/microservices-ready-modules`. Tài liệu này mô tả source hiện tại; các tài liệu cũ nhắc tới Hydro không còn là nguồn sự thật.

## 1. Hình dạng hệ thống

CodeNavi hiện là **modular monolith Node.js 24 + TypeScript/JavaScript ESM**, phục vụ cả API và SPA:

- `backend/src/main.ts`: entrypoint, đọc `platform/config.ts`, chọn `MongoStore` hoặc `MemoryStore`, khởi động app và shutdown theo tín hiệu.
- `backend/src/app.ts`: composition root HTTP; static SPA, probes, session middleware, CSRF/origin policy, route context, executor registration.
- `backend/src/modules/*`: bounded contexts nghiệp vụ.
- `frontend/src`: vanilla ESM SPA, render theo route `/codenavi/*` và gọi API qua `core/api.mjs`.
- `packages/contracts`: contract version, schema/types, sanitizer privacy cho worker results.
- `packages/judge-*`: logic chấm deterministic/adapter cho Algorithm, System Design và Design Pattern.
- `services/sql-worker`: Python worker riêng cho SQL execution.
- `infra/docker`: Dockerfile/Compose cho web, Mongo, gateway và judge profiles.
- `problems`: content catalog công khai và manifests.
- `tests`: unit, integration, Mongo, SQL và browser E2E.

Topology production hiện hỗ trợ **một tiến trình web vừa nhận API vừa dispatch judge** (`worker=true`). Capability registry là in-memory trong process. Chưa thể scale nhiều web replica hoặc tách dispatcher mà không có shared capability/heartbeat registry và lease ownership phân tán.

## 2. Bounded contexts hiện hữu

| Context | Source chính | Trách nhiệm hiện tại | Không sở hữu |
|---|---|---|---|
| Identity | `modules/identity/` | register/login/logout, password scrypt, reset token hash+single-use, persistent sessions, rotation/revocation, suspension, roles/users admin, profile touch | OIDC, email provider thật |
| Problem | `modules/problems/` | problem document, catalog read model, bookmark, visibility | mutation revision lifecycle |
| Revision | `modules/revision/` | active revision lookup, revision lookup, cursor pagination | certification/publish mutation |
| Authoring | `modules/authoring/` | create/validate/publish/archive/import/export immutable revisions, executor certification evidence | public catalog |
| Submission | `modules/submissions/` | idempotent admission, custom Run admission, history/detail, cancellation intent, rejudge mutation, progress/stars | physical queue worker |
| Judge Orchestrator | `modules/judging/` | deterministic queue IDs, claim, attempt lease/fencing, heartbeat, cancellation abort, finalization, bounded retry/reconcile | HTTP admission policy |
| Contest | `modules/contest/` | live contest CRUD behavior, registration, clarifications, archive, ACM projection from records | rating/virtual contests |
| Leaderboard | `modules/leaderboard/` | practice leaderboard projection | contest rating |
| Audit | `modules/audit/` | append-only operational audit events | query/admin audit UI |
| Core facade | `modules/core/codenavi-service.ts` | composition root, index creation, executor registry, compatibility facade | business logic mới |

Các service giao tiếp qua narrow dependency ports trong constructor. `CodeNaviService` vẫn là facade tương thích cho routes/tests nhưng không còn chứa phần lớn business logic.

## 3. HTTP/API boundary

Tất cả API nằm dưới `/codenavi/api/v1`. Route modules nhận `ApiRouteContext` và tự kiểm tra quyền/rate limit/input shape. `app.ts` chỉ còn policy dùng chung:

- POST JSON bắt buộc `Content-Type: application/json`, CSRF header khớp session và Origin/Referer cùng host.
- Protected POST yêu cầu signed-in user trừ auth public endpoints và `/dev/role` dev-only.
- Request body có byte limit theo route.
- Mọi response API dùng canonical JSON encoder có giới hạn kích thước.
- Error envelope không lộ stack; lỗi 5xx ghi structured log kèm `requestId`.
- `/livez` không chạm store; `/readyz`/`/healthz` ping store và trả 503 khi store lỗi.
- Security headers/CSP/HSTS được áp qua `http/security.ts`.

`POST /dev/role` chỉ tồn tại khi `devLocal`; production config cấm `CODENAVI_DEV_LOCAL=1`.

## 4. Identity/session hiện tại

- Mật khẩu dùng Node `crypto.scrypt` có per-user salt và `timingSafeEqual`; format `scrypt$cost$r$p$salt$hash`.
- Session account persistent trong `codenavi.identity.sessions`; DB chỉ lưu SHA-256 sid hash.
- Cookie `HttpOnly; SameSite=Lax; Path=/; Max-Age`, thêm `Secure` khi cấu hình production.
- Session rotation tạo successor hash và revoke predecessor; logout/password reset/password change/suspension revoke phù hợp.
- Bootstrap admin chỉ chạy khi có đủ `CODENAVI_BOOTSTRAP_ADMIN_EMAIL` và `CODENAVI_BOOTSTRAP_ADMIN_PASSWORD`; không default password.
- Roles: `guest`, `learner`, `author`, `reviewer`, `contestManager`, `moderator`, `admin`, với permission server-side. Admin/moderator có thể list users, suspend và đổi role qua API.

Hạn chế hiện tại: chưa có OIDC/OAuth, chưa có email verification provider thật, password reset chỉ phát qua injected mailer hook; nếu không cấu hình mailer, token không được giao cho user production.

## 5. Submission/judge lifecycle hiện tại

1. Admission parse request bằng contracts, kiểm tra revision active/published, runtime certificate, source size và custom-input certificate.
2. Operation reservation unique `(domainId, uid, purpose, keyHash)` lưu fingerprint và `pendingRecord` để retry idempotent/recoverable.
3. Record native shape được materialize vào `records`, lifecycle `queued`, generation/attempt/sequence khởi tạo.
4. Queue item deterministic `(recordId,generation)` upsert vào `tasks`.
5. Dispatcher claim queue item, CAS record từ queued sang active với lease hash/expiry; sequence tăng.
6. Worker executor chạy trong process adapter hoặc remote service; heartbeat gia hạn lease, mất fence abort controller.
7. `finalize` chỉ chấp nhận kết quả khi domain/record/generation/attempt/lease/expiry/sequence còn đúng. Custom Run không verdict và map `STATUS_IGNORED`; Submit chỉ AC mới score 100.
8. Cancellation tăng generation/sequence, set canceled và cleanup markers; rejudge chỉ cho terminal record không còn cleanup pending, snapshot generation vào `record.histories` rồi enqueue generation mới.
9. `reconcile` materialize operation reservations và recover expired leases với retry tối đa 3.

Lifecycle hiện có `queued`, `preparing`, `running`, `finished`, `canceled` cùng các trạng thái dự phòng `compiling/checking` trong `ACTIVE`; cleanup uncertainty là flag riêng. Chưa có state machine đầy đủ `claimed/judging/failed/canceling/cleanup_pending` như target Phase 02.

## 6. Data ownership

MongoDB là authoritative store khi production. `MemoryStore` là test/dev double với cùng CollectionLike/Store interface và duplicate-key behavior cơ bản; production fail-closed nếu thiếu Mongo.

Collections chính:

- `problems`, `bookmarks`
- `codenavi.revisions`, `codenavi.publications`
- `codenavi.operations`, `records`, `tasks`, `record.histories`
- `codenavi.contests`, `codenavi.contest.registrations`, `codenavi.contest.clarifications`
- `codenavi.user.profiles`, `codenavi.audit`
- `codenavi.identity.users`, `codenavi.identity.sessions`, `codenavi.identity.tokens`

## 7. Execution trust boundaries

- Browser không bao giờ nhận hidden testcase/reference/mutant/private waves/OCP probe payloads; public DTO sanitizer là contract boundary.
- Judge capability chỉ đăng ký khi executor có version, runtime digest, evidence reference, cancellation support và cờ verified.
- Algorithm/Pattern remote runtimes fail-closed khi không có GoJudge/attestation trong production.
- SQL worker là process riêng; app không cấp Docker socket cho web container. SQL worker mới được quyền điều khiển database execution containers.
- System Design simulator local deterministic và tự attest trước khi đăng ký.
- AI không tham gia quyết định verdict.

## 8. Frontend hiện tại

SPA vanilla ESM có router client-side, state/session module và feature folders. Auth UI `/codenavi/signin` hỗ trợ login/register/reset/change password/logout. Catalog/problem/workspace/history/leaderboard/contest/authoring đều render từ API thật. CSP yêu cầu script self-hosted; inline bootstrap theme đã tách thành `boot-theme.mjs`.

## 9. Giới hạn đã biết

- Capability registry in-memory chặn multi-replica/multi-process judge routing.
- Rate limiter in-memory chỉ đúng cho monolith một process.
- Chưa có distributed lock service ngoài Mongo CAS/leases.
- Chưa có audit query API/UI.
- Contest chưa rating/virtual participation/team mode.
- Tài liệu cũ còn một số Hydro references đang được thay thế trong đợt refactor này.
