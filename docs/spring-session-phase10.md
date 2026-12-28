# Phase 10 — Phiên web/native, quyền theo domain và thu hồi phiên trên Spring Boot + PostgreSQL 17

Bằng chứng đo cục bộ cho hạng mục Phase 10 "Hoàn thiện phiên web, đăng nhập native, quyền theo domain và thu hồi phiên" và phần bàn giao dịch vụ cho Phase 12/15. Audit khởi động PostgreSQL 17 và Spring Boot thật từ cây sạch rồi gọi HTTP thật; không sửa mã nguồn Spring, không dùng MockMvc cho bảng HTTP dưới đây.

## Phạm vi đo

- Container PostgreSQL 17 riêng với tiền tố `codenavi-tc10sess-*`, image local `postgres:17` (digest `00bac32e99d4924150fa2a55aa5ae7ef0cea493b04f9484af55219ca20152a57`), `--data-checksums`, cổng loopback ngẫu nhiên khác `8888`, mật khẩu chỉ truyền qua biến môi trường.
- Spring Boot 3.4.5 + Kotlin + Flyway + Spring JDBC dựng jar từ cây sạch (`:app:bootJar -x test --offline`), chạy trên `127.0.0.1` cổng `0`, `CODENAVI_PG_PASSWORD`/`CODENAVI_SESSION_SECRET`/`CODENAVI_SECURE_COOKIES=true` chỉ truyền qua biến môi trường.
- Flyway chạy tự động **13** migration thành công; `/readyz` = 200, `/healthz` = 200; `/codenavi/api/v1/system/routes` trả `backend=spring-boot-kotlin-postgresql17`, `mongodb=false`.
- Vì mã sạch chưa có endpoint đăng nhập/đăng ký HTTP, dữ liệu người dùng (domain `default` và `school-tc10`, role `learner`/`author`/`admin`), bài tập (công khai + nháp + metadata riêng) và phiên được gieo trực tiếp vào PostgreSQL bằng SQL dùng đúng sơ đồ băm `HMAC-SHA256(sessionSecret, rawSessionId)` của ứng dụng. Không có mật khẩu hay token nào bị ghi vào log hay bằng chứng.

## Kết quả HTTP thật đo được

| Hạng mục | Yêu cầu gửi | Kết quả đo thật |
| --- | --- | --- |
| Phiên khách | GET phiên, không cookie/token | 200 `authenticated=false`, `domainId/uid/username=null`, `roles=[]` |
| Phiên web bằng cookie | GET phiên kèm `codenavi_sid` + `codenavi_csrf` | 200 `authenticated=true`, `domainId=default`, `uid=101`, `username=tc10-learner`, `roles=["learner"]`; không có trường `authMethod`; **không có `Set-Cookie`** |
| Vai trò tác giả trong phiên | Cookie người dùng `tc10-author` | 200 `roles=["admin","author","learner"]` (chỉ hiển thị trong DTO phiên) |
| CSRF thiếu | POST bookmark có cookie phiên nhưng thiếu `X-CodeNavi-CSRF` | 403 `CSRF_INVALID`, `requestId` phản hồi đúng header `X-Request-Id`, `Cache-Control: no-store` |
| CSRF sai | POST bookmark cookie phiên + header CSRF lệch cookie | 403 `CSRF_INVALID` |
| CSRF hợp lệ | POST bookmark 9002 cookie + header CSRF khớp cookie | 200 `{"problemId":9002,"bookmarked":true}` |
| CSRF hợp lệ nhưng bài nháp | POST bookmark 9003 | 404 `PROBLEM_NOT_FOUND` |
| Mutate không xác thực | POST bookmark 9004 không cookie/token | 401 `AUTH_REQUIRED`, `requestId` phản hồi đúng header |
| Bearer native hợp lệ | `Authorization: Bearer codenavi-api.<sid>` GET phiên | 200 `authenticated=true`, đúng domain/uid/username/roles, không có `authMethod` |
| Bearer miễn CSRF | POST bookmark 9004 chỉ có Bearer hợp lệ | 200 `{"problemId":9004,"bookmarked":true}` |
| Bearer sai audience | Bearer `wrong-aud.<sid>` POST bookmark và GET phiên | 401 `TOKEN_INVALID` cho cả hai |
| Bearer hỏng / phiên lạ | `Bearer tc10-malformed`; Bearer audience đúng nhưng sid không tồn tại | 401 `TOKEN_INVALID` cho cả hai |
| Cô lập domain khi đọc | Khách (mặc định `default`) và phiên `school-tc10` | Khách: 2 bài `[9002 TC10 Problem A, 9004 TC10 Second A]`; domain B: 1 bài `[TC10 Problem B]`, 0 tiêu đề domain A; cùng `docId=9002` trả tiêu đề khác nhau theo domain |
| DTO công khai | GET chi tiết 9002 không xác thực | 200, chỉ 8 khóa `activeRevisionId,difficulty,docId,mode,pillar,slug,tags,title`; 0 `metadata`/`privateField`/`privateResult`; bài nháp 9003 trả 404 `PROBLEM_NOT_FOUND` |
| Cô lập bookmark | Bookmark 9002 bởi domain A, 9004 bởi bearer domain A, 9002 bởi domain B | 3 dòng đúng `default\|9002\|101`, `default\|9004\|101`, `school-tc10\|9002\|101` (2 dòng domain A, 1 dòng domain B) |
| Quyền theo vai trò trên endpoint | Tác giả/admin đọc chi tiết nháp 9003 và bookmark 9003 | Đều 404 `PROBLEM_NOT_FOUND` giống learner; `roleGatedBehaviorObserved=false`; 0 lời gọi kiểm tra vai trò trong controller |
| Đăng xuất cookie thiếu CSRF | POST logout cookie phiên | 403 `CSRF_INVALID` |
| Đăng xuất cookie hợp lệ | POST logout cookie + CSRF khớp | 200 `{"ok":true}`, `Set-Cookie` vắng mặt; dòng phiên 1→0; GET phiên sau đó `authenticated=false`; mutate sau đó 401 `AUTH_REQUIRED` |
| Thu hồi theo thiết bị | Thu hồi phiên cookie A, giữ phiên Bearer B | A còn 0 dòng, `authenticated=false`; B còn 1 dòng, GET phiên 200 `authenticated=true`, POST bookmark 200 `bookmarked=true` |
| Đăng xuất chỉ bằng Bearer | POST logout chỉ có Bearer, không cookie | 200 `{"ok":true}` nhưng dòng phiên **vẫn còn 1**, GET phiên sau đó vẫn `authenticated=true` (không thu hồi Bearer) |
| Thu hồi phía máy chủ | Xóa đúng dòng phiên Bearer trong DB (như `revokeSession`) | Dòng 0; GET phiên 401 `TOKEN_INVALID`; POST bookmark 401 `TOKEN_INVALID`; phiên cookie khác vẫn `authenticated=true` |
| Xoay phiên (mô phỏng DB) | Xóa sid cũ + chèn sid mới trong một giao dịch (không có endpoint HTTP) | Sid cũ: Bearer 401 `TOKEN_INVALID`, cookie `authenticated=false`; sid mới: Bearer 200 `authenticated=true`, cookie `authenticated=true` |

## Khoảng trống đo được (lý do giữ mở)

- **Không có đăng nhập web/native qua HTTP**: `POST` tới các đường dẫn đăng nhập, đăng ký, cấp token, xoay phiên, làm mới phiên đều trả **500 `INTERNAL_ERROR`** (chưa có mapping; bộ xử lý ngoại lệ chung bắt `NoResourceFoundException` thành 500). `AuthController.kt` chỉ có 1 `@GetMapping` (phiên) và 1 `@PostMapping` (đăng xuất); 0 mapping đăng nhập/đăng ký/token/xoay/làm mới trong toàn bộ 34 tệp Kotlin chính.
- **Không cấp `Set-Cookie`**: 0 lời gọi `Set-Cookie`/`addCookie` trong mã Kotlin chính; thuộc tính `codenavi.secure-cookies` có trong cấu hình nhưng 0 lần được đọc trong Kotlin. Không có xác minh mật khẩu (0 tham chiếu `password_hash`/`PasswordEncoder`/`BCrypt`/`verifyPassword`/`checkPassword`).
- **Đăng xuất Bearer là no-op**: chỉ đọc cookie `codenavi_sid`; không thu hồi phiên Bearer, không xóa cookie phía client.
- **Xoay phiên chỉ ở tầng service**: `IdentityApi.rotateSession` tồn tại nhưng không có endpoint HTTP; bằng chứng HTTP chỉ mô phỏng thao tác DB tương đương.
- **Chưa có phân quyền theo vai trò**: vai trò chỉ xuất hiện trong DTO phiên; 0 kiểm tra `hasRole`/`isStaff`/`ForbiddenError` trong controller; tác giả/admin và learner nhận cùng kết quả trên endpoint công khai.
- **Bàn giao Phase 12**: `GET /codenavi/api/v1/submissions` với Bearer hợp lệ trả 200 `[]`; `POST /codenavi/api/v1/submissions` trả 500 `INTERNAL_ERROR` (chưa có HTTP controller cho nộp/chạy/hủy). Không có đăng nhập thật cho Android, chưa có đồng bộ hai thiết bị thật hay thiết bị Android thật.
- **Bàn giao Phase 15**: 11 nhóm được khai báo trong `/system/routes`; mã sạch có 5 lớp `@RestController` (4 API công khai: `AuthController`, `CatalogController`, `SubmissionController`, `SystemController`; 1 cầu worker nội bộ: `InternalJudgingWorkerController`). 7/11 nhóm chưa có controller HTTP công khai: `audit`, `authoring`, `contest`, `game`, `judging`, `leaderboard`, `tutor`.

## API mẫu cho Phase 12/15 (đo thật)

- Phiên đã xác thực (cookie hoặc Bearer):

```json
{"authenticated":true,"domainId":"default","uid":101,"username":"tc10-learner","roles":["learner"]}
```

- Phiên khách: `{"authenticated":false,"domainId":null,"uid":null,"username":null,"roles":[]}`.
- Bookmark (mutate cần CSRF nếu dùng cookie; Bearer hợp lệ miễn CSRF): gửi `{"bookmarked":true}` nhận `{"problemId":9002,"bookmarked":true}`; nháp trả 404 `PROBLEM_NOT_FOUND`.
- Đăng xuất cookie hợp lệ: `{"ok":true}`.
- Phong bì lỗi ổn định: `{"error":{"code":"CSRF_INVALID","requestId":"tc10-probe-csrf-missing"}}` (echo `X-Request-Id`); các mã đo được: `CSRF_INVALID` (403), `TOKEN_INVALID` (401), `AUTH_REQUIRED` (401), `PROBLEM_NOT_FOUND` (404), `INTERNAL_ERROR` (500).
- Lịch sử nộp bài: GET với Bearer hợp lệ trả 200 `[]`; POST nộp bài trả 500 `INTERNAL_ERROR` (khoảng trống Phase 12).

## Nhật ký đã lọc và kiểm soát bí mật

- Log stdout/stderr của Spring được quét sau toàn bộ probe: 0 lần xuất hiện mật khẩu DB, 0 `sessionSecret`, 0 raw session id (10 giá trị), 0 CSRF token (5 giá trị), 0 chuỗi Bearer token, 0 mật khẩu probe.
- JSON bằng chứng chuẩn được quét lại: không chứa mật khẩu, secret, raw session id, CSRF token, cổng loopback, tên container, đường dẫn host hay dấu thời gian (9 cờ sanitization đều `false`).
- Dọn dẹp trong `finally`: dừng tiến trình Spring, xóa đúng container ID riêng, xóa thư mục tạm; 0 container còn sót theo tiền tố `codenavi-tc10sess-`.

## Bằng chứng kiểm thử Spring hiện có (cây sạch)

Chạy trên cây trích từ `git archive HEAD` với `JAVA_HOME` trỏ JDK 24 và `--offline`:

- `gradlew.bat test :contract-tests:test :architecture-tests:test :app:integrationTest --console=plain --offline`: exit 0 sau 55.192 ms.
  - `HttpContractTest` **5/5** PASS; `ArchitectureBoundaryTest` **7/7** PASS; unit test **6/6** PASS (`AuditHashChainTest` 1, `ContestWindowPolicyTest` 1, `PlatformDomainTest` 4).
  - `:app:integrationTest` **23/23** PASS (0 fail, 0 error, 0 skip) trên Testcontainers PostgreSQL 17: `CatalogIdentityContractIntegrationTest` 2, `ContentSeedAndExplainIntegrationTest` 2, `FlywayAmcheckAndSecurityIntegrationTest` 3, `IdentityAndAccessIntegrationTest` 2, `OjCoreInvariantsIntegrationTest` 4, `Wave2AdmissionLeaseGameIntegrationTest` 3, `Wave3ContestLearningMigrationResilienceIntegrationTest` 5, `WorkerHttpBridgeIntegrationTest` 2.
  - `IdentityAndAccessIntegrationTest` (MockMvc + PostgreSQL 17 thật) chứng minh ở tầng dịch vụ: CSRF thiếu/sai trả 403, Bearer sai audience 401, Bearer hợp lệ bookmark không cần CSRF, thu hồi phiên web giữ phiên app, `rotateSession` hủy sid cũ và kích hoạt sid mới, cô lập bookmark hai domain.
- Testcontainers tự dọn container của nó; sau khi chạy kiểm tra lại 0 container `testcontainers`/`ryuk` còn tồn tại.

## Kiểm chứng cây sạch

- `node infra/release/spring-session-phase10-audit.mjs --repo <cây trích> --out <đích>` sinh lại JSON chuẩn, `invariantsOK=true`, `completionOK=false`, 0 container sót.
- `node --test --test-concurrency=1 tests/infra/spring-session-phase10.test.mjs` kiểm bằng chứng chuẩn, kiểm bộ đánh giá từ chối 38 biến thể sửa dữ liệu, rồi chạy lại audit sống và so khớp từng trường với bằng chứng đã commit.
- Các cổng bắt buộc khác trên cây trích sạch: `tests/infra/folder-layout.test.mjs`, `tests/contracts/api-evolution-tc22.test.mjs`, `infra/scripts/gates/boundaries.mjs`, `infra/scripts/gates/check-doc-links.mjs docs/spring-session-phase10.md`.

## Phân loại phạm vi và các mục NOT_RUN

- Nhãn phạm vi: `real-local-spring-boot-postgresql17-http`, `local-testcontainers-pg17-clean-tree`; các nhãn khoảng trống `NOT_IMPLEMENTED`, `ROLES_IN_SESSION_DTO_ONLY`, `SERVICE_ONLY_NO_HTTP_ENDPOINT`, `PARTIAL_GAP_OPEN`.
- `NOT_RUN_CI` chạy GitHub Actions; bằng chứng chỉ từ kiểm chứng cây sạch cục bộ.
- `NOT_RUN_EXTERNAL_SANDBOX` sandbox Linux bên ngoài; `NOT_RUN` cụm Patroni HA/staging thật (chỉ một container PostgreSQL 17 cục bộ).
- `NOT_RUN_HUMAN_STUDY` nghiên cứu người dùng; `NOT_RUN` chứng nhận G6.
- `NOT_RUN` thiết bị Android thật, đồng bộ hai thiết bị thật, đăng nhập thật trên ứng dụng Android, và các module HTTP nghiệp vụ Phase 15 chưa có controller.
