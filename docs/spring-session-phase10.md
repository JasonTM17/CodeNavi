# Phase 10 — Phiên web, đăng nhập native, phân quyền theo domain/vai trò và thu hồi phiên trên Spring Boot + PostgreSQL 17

Bằng chứng đo cục bộ cho hạng mục Phase 10 “Hoàn thiện phiên web, đăng nhập native, quyền theo domain và thu hồi phiên” và bàn giao dịch vụ cho Phase 12/15. Audit khởi động PostgreSQL 17 và Spring Boot thật từ cây đang kiểm rồi gọi HTTP thật; không dùng MockMvc cho bảng HTTP dưới đây.

## Phạm vi đo

- Container PostgreSQL 17 riêng với tiền tố `codenavi-tc10sess-*`, image local `postgres:17`, `--data-checksums`, cổng loopback ngẫu nhiên khác `8888`, mật khẩu chỉ truyền qua biến môi trường.
- Spring Boot 3.4.5 + Kotlin 2.1.21 + Flyway + Spring JDBC dựng jar từ cây kiểm tra (`:app:bootJar -x test --offline`, tái dùng jar hiện có nếu mới hơn mọi nguồn), chạy trên `127.0.0.1` cổng `0`; `CODENAVI_PG_PASSWORD`, `CODENAVI_SESSION_SECRET` chỉ truyền qua biến môi trường; `CODENAVI_SECURE_COOKIES=true` được bật rõ ràng.
- Flyway chạy tự động **13** migration thành công; `/readyz` = 200, `/healthz` = 200; `/codenavi/api/v1/system/routes` trả `backend=spring-boot-kotlin-postgresql17`, `mongodb=false`.
- Tài khoản học viên `tc10-learner` (uid 101, domain `default`) và `tc10-salted` được tạo qua HTTP `register` thật. Tài khoản tác giả `tc10-author` (uid 102, role `learner,author`) và quản trị `tc10-admin` (uid 103, role `learner,admin`) được gieo vào bảng `identity.users` với hash PBKDF2 thật rồi đăng nhập qua HTTP thật. Domain thứ hai `school-tc10` (người dùng `tc10-bob`, uid 101) và các bài tập mẫu được gieo bằng SQL dùng đúng sơ đồ băm `HMAC-SHA256(sessionSecret, rawSessionId)`. Không có mật khẩu, secret hay token nào bị ghi vào log hay bằng chứng.

## Kết quả HTTP thật đo được

| Hạng mục | Yêu cầu gửi | Kết quả đo thật |
| --- | --- | --- |
| Đăng ký | `POST /codenavi/api/v1/auth/register` với `tc10-learner` | **201**, uid 101, `domainId=default`, `roles=["learner"]`, không có `token`; 2 `Set-Cookie` (`codenavi_sid`, `codenavi_csrf`) đều `HttpOnly; SameSite=Lax; Path=/; Secure; Max-Age=604800`, giá trị dài 64; `csrfToken` trong body khớp cookie CSRF |
| Băm mật khẩu | Đọc `identity.users.password_hash` của `tc10-learner` | Dạng `pbkdf2_sha256$210000$<salt>$<hash>`: thuật toán `pbkdf2_sha256`, 210000 vòng, salt 16 byte, khóa 32 byte, 4 phần, không chứa plaintext; đăng ký `tc10-salted` cùng mật khẩu cho hash khác |
| Trùng tên / leo thang quyền | Đăng ký lại `tc10-learner`; đăng ký `tc10-esc` kèm `roles:["admin"]` | Trùng: **409 `USERNAME_UNAVAILABLE`**; kèm `roles`: **400 `INVALID_BODY`**, 0 người dùng `tc10-esc` được tạo; role lưu trong DB của `tc10-learner` chỉ `learner` |
| Đăng nhập web | `POST /codenavi/api/v1/auth/login` đúng/sai mật khẩu | Đúng: **200**, 2 cookie như trên, `csrfToken` khớp cookie, không có `token`; sai: **401 `INVALID_CREDENTIALS`** |
| Xoay phiên khi đăng nhập | Đăng nhập lại bằng cookie phiên cũ, thiếu rồi đủ CSRF | Thiếu CSRF: **403 `CSRF_INVALID`**, dòng phiên cũ vẫn 1; đủ CSRF: **200**, sid và CSRF mới khác cũ; dòng cũ 1→0, cookie cũ `authenticated=false`; dòng mới = 1, cookie mới `authenticated=true`, `username=tc10-learner`, `csrfToken` khớp cookie mới |
| Phiên cookie | `GET /codenavi/api/v1/auth/session` kèm cookie | **200** `authenticated=true`, `domainId=default`, `uid=101`, `username=tc10-learner`, `roles=["learner"]`, `user={id:101,name:"TC10 Learner"}`, `permissions={author:false,publish:false,rejudge:false}`, có `csrfToken` khớp cookie, không có trường `authMethod`; response không có `Set-Cookie` |
| CSRF web | POST bookmark 9002 thiếu/sai/đúng `X-CodeNavi-CSRF`; POST nháp 9003; logout thiếu CSRF | Thiếu/sai: **403 `CSRF_INVALID`** (echo `X-Request-Id`, `Cache-Control: no-store`, envelope `{error:{code,requestId}}`); đúng: **200** `{"problemId":9002,"bookmarked":true}`; nháp: **404 `PROBLEM_NOT_FOUND`**; logout thiếu CSRF: **403 `CSRF_INVALID`** |
| Phiên khách | GET phiên/chi tiết/danh sách không xác thực; POST bookmark; POST authoring | Phiên **200** `authenticated=false`, `domainId/uid/username/user=null`, `roles=[]`, không có `csrfToken`/`session`, `permissions` đều false; chi tiết 9002 **200** đúng 8 khóa `activeRevisionId,difficulty,docId,mode,pillar,slug,tags,title`, 0 `metadata`/`privateField`/`privateResult`; danh sách **200** 2 bài `[9002 TC10 Problem A, 9004 TC10 Second A]`; nháp 9003 **404 `PROBLEM_NOT_FOUND`**; bookmark **401 `AUTH_REQUIRED`**; authoring **401 `AUTHENTICATION_REQUIRED`** |
| Cấp Bearer native | Login kèm header `X-CodeNavi-Client: native` và login kèm body `audience:"codenavi-api"` | Cả hai **200**, trả `token` dạng `codenavi-api.<sid>` đúng 64 hex, khớp sid cookie của chính response, hai token khác nhau; login web thường không có `token` |
| Bearer native hợp lệ | `Authorization: Bearer codenavi-api.<sid>` GET phiên và POST bookmark 9004 không CSRF | GET **200** `authenticated=true`, đúng domain/uid/username/roles, **không có `csrfToken`**, không có `authMethod`; POST bookmark **200** `{"problemId":9004,"bookmarked":true}` không cần CSRF |
| Bearer sai/hỏng/lạ | Audience `wrong-aud.<sid>`, `Bearer tc10-malformed`, `codenavi-api.<sid lạ>` | Đều **401 `TOKEN_INVALID`** (GET phiên và POST bookmark đều bị từ chối ở filter) |
| Đăng xuất cookie | POST logout cookie + CSRF khớp | **200** `{"ok":true}`; 2 `Set-Cookie` xóa rỗng (`codenavi_sid=`, `codenavi_csrf=`) có `HttpOnly; SameSite=Lax; Path=/; Secure; Max-Age=0`; dòng phiên 1→0; GET phiên sau đó `authenticated=false`; mutate sau đó **401 `AUTH_REQUIRED`** |
| Đăng xuất Bearer | POST logout chỉ có Bearer, không cookie/CSRF | **200** `{"ok":true}`, 2 `Set-Cookie` xóa rỗng; dòng phiên 1→0; GET phiên và POST bookmark sau đó **401 `TOKEN_INVALID`**; phiên cookie khác vẫn `authenticated=true` |
| Thu hồi theo thiết bị | Đăng xuất phiên cookie A, giữ phiên Bearer B | A còn 0 dòng, `authenticated=false`; B còn 1 dòng, GET phiên **200** `authenticated=true`, POST bookmark **200** `bookmarked=true` |
| Thu hồi phía máy chủ | Xóa đúng dòng phiên Bearer trong DB | Trước 1 → sau 0; GET phiên **401 `TOKEN_INVALID`**; POST bookmark **401 `TOKEN_INVALID`**; phiên cookie khác vẫn `authenticated=true` |
| Cô lập domain khi đọc/ghi | Cookie domain `default` và cookie `school-tc10` | Khách mặc định: 2 bài; domain B: 1 bài `[TC10 Problem B]`, 0 tiêu đề domain A; cùng `docId=9002` trả tiêu đề khác nhau theo domain; bookmark domain B **200**; 3 dòng đúng `default\|9002\|101`, `default\|9004\|101`, `school-tc10\|9002\|101` |
| Phân quyền authoring | POST tạo bài với khách / learner / author / admin | Khách **401 `AUTHENTICATION_REQUIRED`**; learner **403 `PERMISSION_DENIED`**; author **201** `problemId=1,status=draft`; admin **201** `problemId=2,status=draft` |
| Phân quyền admin audit | GET `/codenavi/api/v1/admin/audit` với learner / author / admin | Learner **403 `PERMISSION_DENIED`**; author **403 `PERMISSION_DENIED`**; admin **200**, `items` gồm 2 bản ghi `revision.create` của uid 102 và 103, `limit=50`, khóa response `items,limit` |

Quét nguồn Kotlin chính (66 tệp): 4 lời gọi `Set-Cookie`/`addCookie`, 5 lần đọc thuộc tính `secureCookies`/`secure-cookies`, 23 tham chiếu băm mật khẩu/PBKDF2, `AuthController` có 3 `@PostMapping` và 1 `@GetMapping`, 0 mapping OIDC, 0 mapping đặt/đổi mật khẩu, 0 tham chiếu rate-limit trong identity/security, 0 tham chiếu lưu/xác minh email; 41 kiểm tra vai trò nằm trong tầng service và 0 trong controller (controller chỉ là transport adapter).

## Khoảng trống và mục còn mở (lý do giữ `completionOK=false`)

- **OIDC/đặt lại mật khẩu/rate-limit/email chưa có HTTP**: 0 mapping OIDC và 0 mapping password/reset/forgot trong controller; 0 tham chiếu rate-limit trong mã identity/security; 0 tham chiếu lưu/xác minh email mặc dù schema `identity` đã có cột/bảng (`email_hash`, `email_encrypted`, `email_tokens`, `oidc_states`). Đăng nhập HTTP chỉ phục vụ domain `default`, chưa có header chọn domain đa tenant.
- **Phase 12**: `GET /codenavi/api/v1/submissions` với Bearer hợp lệ trả **200 `[]`**; POST không xác thực **401 `AUTH_REQUIRED`**; POST có Bearer với body rỗng trả **400 `PROBLEM_ID`** (route đã có và validate, nhưng audit này không chạy một lượt nộp bài đầy đủ). Chưa có đăng nhập thật trên thiết bị Android, chưa có đồng bộ hai thiết bị thật (`NOT_RUN`).
- **Phase 15**: `/codenavi/api/v1/system/routes` khai báo 11 nhóm; quét nguồn thấy 12 lớp `@RestController` gồm 11 API công khai (`AuditController`, `AuthController`, `AuthoringController`, `CatalogController`, `ContestController`, `GameController`, `JudgingController`, `LeaderboardController`, `SubmissionController`, `SystemController`, `TutorController`) và 1 cầu worker nội bộ `InternalJudgingWorkerController`; cả 11/11 nhóm đã có controller HTTP công khai (`groupsWithoutPublicHttpController=[]`). Tuy vậy bàn giao dịch vụ thật cho Phase 12/15 vẫn giữ mở vì chưa nối thiết bị Android thật/đồng bộ thật và chưa chạy lại toàn bộ bộ kiểm thử Gradle trong audit này.
- **Không chạy lại trong audit này**: bộ Gradle unit/contract/architecture/integration (`NOT_RUN`), GitHub Actions CI (`NOT_RUN_CI`), sandbox Linux bên ngoài (`NOT_RUN_EXTERNAL_SANDBOX`), cụm Patroni HA/staging thật (`NOT_RUN`), nghiên cứu người dùng (`NOT_RUN_HUMAN_STUDY`), chứng nhận G6 (`NOT_RUN`).

## API mẫu đo thật

- Phiên cookie đã xác thực (giá trị `csrfToken` đã che):

```json
{"authenticated":true,"csrfToken":"<redacted>","domainId":"default","permissions":{"author":false,"publish":false,"rejudge":false},"roles":["learner"],"session":{"displayName":"TC10 Learner","domainId":"default","roles":["learner"],"uid":101,"username":"tc10-learner"},"uid":101,"user":{"id":101,"name":"TC10 Learner"},"username":"tc10-learner"}
```

- Phiên khách: `{"authenticated":false,"domainId":null,"permissions":{"author":false,"publish":false,"rejudge":false},"roles":[],"uid":null,"user":null,"username":null}`.
- Đăng ký/đăng nhập trả 201/200 với các khóa `authenticated,csrfToken,domainId,ok,permissions,roles,session,uid,user,username`; khi yêu cầu native có thêm `token` dạng `codenavi-api.<sid>`.
- Bookmark (mutate cần CSRF nếu dùng cookie; Bearer hợp lệ miễn CSRF): gửi `{"bookmarked":true}` nhận `{"problemId":9002,"bookmarked":true}`; nháp trả 404 `PROBLEM_NOT_FOUND`.
- Đăng xuất trả `{"ok":true}` và 2 `Set-Cookie` xóa phiên/CSRF.
- Phong bì lỗi ổn định: `{"error":{"code":"CSRF_INVALID","requestId":"tc10-probe-csrf-missing"}}` (echo `X-Request-Id`); các mã đo được: `CSRF_INVALID` (403), `TOKEN_INVALID` (401), `AUTH_REQUIRED` (401), `AUTHENTICATION_REQUIRED` (401), `PERMISSION_DENIED` (403), `INVALID_CREDENTIALS` (401), `USERNAME_UNAVAILABLE` (409), `INVALID_BODY` (400), `PROBLEM_NOT_FOUND` (404), `PROBLEM_ID` (400).
- Admin audit: `{"items":[...],"limit":50}` với 2 sự kiện `revision.create` (uid 102, 103).

## Nhật ký đã lọc và kiểm soát bí mật

- Log stdout/stderr của Spring được quét sau toàn bộ probe: 0 lần xuất hiện mật khẩu DB, 0 `sessionSecret`, 0 raw session id (15 giá trị gồm cả sid gieo và sid lạ), 0 CSRF token (14 giá trị), 0 chuỗi Bearer token (6 token), 0 mật khẩu thử nghiệm (5 giá trị).
- JSON bằng chứng chuẩn được quét lại: 10 cờ sanitization (`containsDbPassword`, `containsSessionSecret`, `containsRawSessionId`, `containsCsrfToken`, `containsBearerToken`, `containsProbePassword`, `containsLoopbackPort`, `containsContainerName`, `containsHostPath`, `containsTimestamp`) đều `false`.
- Dọn dẹp trong `finally`: dừng tiến trình Spring, xóa đúng container ID riêng, xóa thư mục tạm; 0 container còn sót theo tiền tố `codenavi-tc10sess-`.

## Kiểm chứng cây sạch

- `node infra/release/spring-session-phase10-audit.mjs` sinh lại `infra/release/spring-session-phase10-evidence-v1.json` chuẩn LF, `schemaVersion=spring-session-phase10-evidence-v1`, `invariantsOK=true`, `completionOK=false`, 0 container sót.
- `node --test --test-concurrency=1 tests/infra/spring-session-phase10.test.mjs` kiểm bằng chứng chuẩn, kiểm bộ đánh giá từ chối 334 biến thể sửa dữ liệu, rồi chạy lại audit sống và so khớp từng trường với bằng chứng đã commit (3/3 pass, 0 fail, 0 skip).
- Các cổng bắt buộc khác: `tests/infra/folder-layout.test.mjs`, `tests/contracts/api-evolution-tc22.test.mjs`, `infra/scripts/gates/boundaries.mjs` và `infra/scripts/gates/check-doc-links.mjs docs/spring-session-phase10.md` đều exit 0.
- Bộ Gradle Spring (unit/contract/architecture/integration) không được chạy lại bởi audit này; không dùng kết quả của lần chạy khác làm bằng chứng thay thế.

## Phân loại phạm vi và các mục NOT_RUN

- Nhãn phạm vi: `real-local-spring-boot-postgresql17-http`; nhãn tính năng `IMPLEMENTED_VERIFIED_HTTP`, `ENFORCED_ON_PROBED_ENDPOINTS`, `LOGIN_ROTATES_COOKIE_SESSION`, `NATIVE_LOGIN_ISSUES_CODENAVI_API_BEARER`; nhãn khoảng trống `NOT_IMPLEMENTED` (OIDC, rate-limit, lưu/xác minh email), `PARTIAL_GAP_OPEN` (Phase 12), `HTTP_SURFACE_COMPLETE_HANDOFF_OPEN` (Phase 15).
- `NOT_RUN_CI` chạy GitHub Actions; `NOT_RUN_EXTERNAL_SANDBOX` sandbox Linux bên ngoài; `NOT_RUN` cụm Patroni HA/staging thật.
- `NOT_RUN_HUMAN_STUDY` nghiên cứu người dùng; `NOT_RUN` chứng nhận G6.
- `NOT_RUN` thiết bị Android thật, đồng bộ hai thiết bị thật, đăng nhập thật trên ứng dụng Android và bàn giao cuối Phase 12/15.
