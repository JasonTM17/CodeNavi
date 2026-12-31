# Phase 10 — Phiên web, đăng nhập native, phân quyền theo domain/vai trò, thu hồi phiên và bàn giao dịch vụ trên Spring Boot + PostgreSQL 17

Bằng chứng đo cục bộ cho hạng mục Phase 10 “Hoàn thiện phiên web, đăng nhập native, quyền theo domain và thu hồi phiên” và bàn giao dịch vụ thật cho Phase 12/15 (API mẫu, nhật ký đã lọc, bằng chứng kiểm thử Spring). Audit khởi động PostgreSQL 17 và Spring Boot thật từ cây đang kiểm rồi gọi HTTP thật; không dùng MockMvc cho các bảng HTTP dưới đây.

## Phạm vi đo

- Container PostgreSQL 17 riêng với tiền tố `codenavi-tc10sess-*`, image local `postgres:17`, `--data-checksums`, cổng loopback ngẫu nhiên khác `8888`, mật khẩu chỉ truyền qua biến môi trường.
- Spring Boot 3.4.5 + Kotlin 2.1.21 + Flyway + Spring JDBC dựng jar từ cây kiểm tra (`:app:bootJar -x test --offline`, tái dùng jar hiện có nếu mới hơn mọi nguồn), chạy trên `127.0.0.1` cổng `0`; `CODENAVI_PG_PASSWORD`, `CODENAVI_SESSION_SECRET` chỉ truyền qua biến môi trường; `CODENAVI_SECURE_COOKIES=true` được bật rõ ràng; `CODENAVI_REPO_ROOT` trỏ đúng cây đang kiểm để `content/game/campaign.json` được đọc ổn định.
- Flyway chạy tự động **13** migration thành công; `/readyz` = 200, `/healthz` = 200; `/codenavi/api/v1/system/routes` trả `backend=spring-boot-kotlin-postgresql17`, `mongodb=false`.
- Tài khoản học viên `tc10-learner` (uid 101, domain `default`) và `tc10-salted` được tạo qua HTTP `register` thật. Tài khoản tác giả `tc10-author` (uid 102, role `learner,author`) và quản trị `tc10-admin` (uid 103, role `learner,admin`) được gieo vào bảng `identity.users` với hash PBKDF2 thật rồi đăng nhập qua HTTP thật. Domain thứ hai `school-tc10` (người dùng `tc10-bob`, uid 101) và các bài tập mẫu được gieo bằng SQL dùng đúng sơ đồ băm `HMAC-SHA256(sessionSecret, rawSessionId)`.
- Bàn giao dịch vụ: sau các probe catalog công khai ban đầu, audit gieo thêm bài `doc_id=41` (`pillar=sysdesign`, `mode=system_design`, published) để chạy lượt game run thật; nộp bài thật dùng bài `doc_id=9002` đã gieo. Không có mật khẩu, secret, token hay source code nào bị ghi vào log hay bằng chứng.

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
| Phân quyền admin audit | GET `/codenavi/api/v1/admin/audit/logs` với learner / author / admin | Learner **403 `PERMISSION_DENIED`**; author **403 `PERMISSION_DENIED`**; admin **200**, `items` gồm 2 bản ghi `revision.create` của uid 102 và 103, `limit=50`, khóa response `items,limit` |

Quét nguồn Kotlin chính (139 tệp): 7 lời gọi `Set-Cookie`/`addCookie`, 5 lần đọc thuộc tính `secureCookies`/`secure-cookies`, 37 tham chiếu băm mật khẩu/PBKDF2, `AuthController` có 3 `@PostMapping` và 1 `@GetMapping`, 1 mapping `oidc` (chỉ liệt kê provider, 0 bước đăng nhập OIDC), 3 mapping đặt/đổi mật khẩu, 11 tham chiếu rate-limit, 23 tham chiếu lưu/xác minh email; 50 kiểm tra vai trò nằm trong tầng service và 0 trong controller (controller chỉ là transport adapter).

## Bàn giao dịch vụ thật: luồng học viên đầy đủ, API mẫu Phase 12/15

### Luồng học viên đã xác thực (real HTTP)

| Bước | Yêu cầu mẫu | Kết quả đo thật |
| --- | --- | --- |
| Catalog có xác thực | GET `/codenavi/api/v1/catalog/problems` với Bearer hợp lệ | **200**, 2 bài, `firstDocId=9002`, khóa `items,nextDocId,nextSortKey` |
| Game map công khai | GET `/codenavi/api/v1/game/map` | **200**, khóa `levels,position,rank,totalStars,worlds`; `rank=bronze`, `totalStars=0`, 12 world, 99 level, vị trí `41` (`world-1-surge`, `w1-c01`, `last=false`) |
| Game profile chưa đăng nhập | GET `/codenavi/api/v1/game/profile` | **401 `AUTHENTICATION_REQUIRED`** |
| Game profile có Bearer | GET `/codenavi/api/v1/game/profile` với Bearer | **200**, khóa `badges,clearedByPillar,position,rank,rankProgress,runLimit,runsUsed,signedIn,starsByPillar,totalStars,uid,weekKey,worlds`; `signedIn=true`, `uid=101`, `totalStars=0`, `runsUsed=0`, `runLimit=100`, 12 world, 0 badge; sau game run `runsUsed=1` |
| Game weekly | GET `/codenavi/api/v1/game/weekly` với Bearer | **200**, khóa `entries,totalPlayers,viewer,weekKey,window`; `totalPlayers=0`, 0 entry, `viewer=null` |
| Game run | POST `/codenavi/api/v1/game/runs` với Bearer, body `levelId=41,problemId=41,topology,runtimeId=sysdesign_sim,idempotencyKey` | **202**, khóa `dayKey,designDigest,generation,levelId,lifecycle,pid,purpose,quota,recordId,replayed`; `pid=41`, `purpose=submit`, `lifecycle=queued`, `generation=1`, `replayed=false`, `levelId=41`, quota khóa `counted,limit,runsUsed` với `counted=true`, `runsUsed=1`, `limit=100`; DB `game.runs` có 1 dòng, 1 dòng settled |
| Game run replay | POST lại đúng body/idempotencyKey | **202**, `replayed=true`, cùng `recordId`, quota `counted=false`, `runsUsed=1` |
| Nộp bài thật | POST `/codenavi/api/v1/submissions` với Bearer, body `problemId=9002,runtimeId=cpp,mode=stdin_stdout,source,idempotencyKey` | **202**, 15 khóa `createdAt,generation,lifecycle,mode,pillar,problemId,purpose,recordId,replayed,revisionId,runKind,runtimeId,score,stars,verdict`; `problemId=9002`, `purpose=submit`, `lifecycle=queued`, `pillar=algorithm`, `mode=stdin_stdout`, `runtimeId=cpp`, `generation=1`, `replayed=false`, có `recordId`, 0 trường source/private |
| Replay nộp bài | POST lại đúng body/idempotencyKey | **202**, `replayed=true`, cùng `recordId`, `lifecycle=queued`, `generation=1` |
| Xung đột idempotency | POST cùng idempotencyKey nhưng đổi source | **409 `IDEMPOTENCY_CONFLICT`** |
| Lịch sử sau nộp | GET `/codenavi/api/v1/submissions` với Bearer | **200**, mảng 1 phần tử, khóa item `createdAt,generation,lifecycle,pid,pillar,purpose,recordId,revisionId,runtimeId,score,stars,verdict`; `pid=9002`, `purpose=submit`, `lifecycle=queued`, `generation=1`, `verdict/score/stars=null`, 0 trường source |
| Chi tiết record | GET `/codenavi/api/v1/submissions/{recordId}` với Bearer | **200**, cùng 12 khóa summary, cùng `recordId`, `pid=9002`, `purpose=submit`, `lifecycle=queued`, 0 trường source/private |
| Chạy mẫu | POST `/codenavi/api/v1/submissions/runs` với Bearer, `runtimeId=python` | **202**, cùng 15 khóa, `purpose=run`, `runKind=sample`, `lifecycle=queued`, `runtimeId=python`, `generation=1`, `replayed=false`, 0 trường source |
| Lịch sử sau chạy | GET `/codenavi/api/v1/submissions` với Bearer | **200**, mảng 2 phần tử |
| Đếm DB sau luồng | Truy vấn PostgreSQL 17 cho domain `default`, uid 101 | `submission.records=3`, `submission.operations=3`, `submission.record_payloads=3`, `submission.outbox_events=3` |

Các probe cũ vẫn giữ nguyên: GET lịch sử ban đầu **200 `[]`**; POST nộp thiếu xác thực **401 `AUTH_REQUIRED`**; POST body rỗng **400 `PROBLEM_ID`**. Các endpoint enqueue trả **202** với `lifecycle=queued`; audit không chạy worker/judge để hoàn tất chấm bài và không tuyên bố verdict/AC.

### API mẫu Phase 12 (auth / session / bookmark / history / submission)

- Bảng `serviceHandoff.phase12ApiSamples` có 20 mẫu thật, đúng thứ tự và status: `auth.register` 201, `auth.login` 200, `auth.session.cookie` 200, `auth.session.bearer` 200, `auth.logout.cookie` 200, `auth.logout.bearer` 200, `catalog.bookmark.cookieCsrf` 200 (`problemId=9002, bookmarked=true`), `catalog.bookmark.bearer` 200 (`problemId=9004, bookmarked=true`), `submission.history.empty` 200 (`count=0`), `submission.submit.unauthenticated` 401 (`AUTH_REQUIRED`), `submission.submit.emptyBody` 400 (`PROBLEM_ID`), `submission.submit.valid` 202 (`queued`, `purpose=submit`, `replayed=false`, có `recordId`), `submission.submit.replay` 202 (`replayed=true`, cùng `recordId`), `submission.submit.conflict` 409 (`IDEMPOTENCY_CONFLICT`), `submission.history.afterSubmit` 200 (`itemCount=1`, 0 trường source), `submission.detail` 200 (chủ sở hữu thấy `source` của chính mình khi payload chưa bị xóa, 0 trường private), `submission.run.sample` 202 (`purpose=run`, `runKind=sample`, `lifecycle=queued`), `game.map` 200 (12 world, 99 level), `game.profile` 200 (`signedIn=true`, `uid=101`, 12 world), `game.run` 202 (`queued`, `purpose=submit`, quota `counted=true`, `runsUsed=1`, `limit=100`).
- Đăng ký/đăng nhập không trả `token` (`tokenFieldAbsent=true`), mỗi response 2 `Set-Cookie`; phiên cookie có `csrfToken` khớp cookie (`cookieSessionExpectedCsrfTokenOnly=true`), phiên Bearer không có `csrfToken`.

### API mẫu Phase 15 (13 nhóm route công khai)

Bảng `serviceHandoff.phase15RouteGroups` có đủ **13/13** nhóm; mỗi mẫu là GET thật trả **200**, quét response thấy **0** secret và **0** khóa private:

| Nhóm | Controller | Yêu cầu mẫu | Kết quả an toàn |
| --- | --- | --- | --- |
| audit | `AuditController` | GET `/codenavi/api/v1/admin/audit/logs` (Bearer admin) | 200, khóa `items,limit`, 2 item, `limit=50` |
| authoring | `AuthoringController` | GET `/codenavi/api/v1/authoring/problems/1/revisions` (Bearer author) | 200, khóa `hasMore,items,pageSize,publicationVersion`, 1 item `draft`, `pageSize=20`, `hasMore=false`, `publicationVersion=0` |
| catalog | `CatalogController` | GET `/codenavi/api/v1/catalog/problems` (Bearer) | 200, khóa `items,nextDocId,nextSortKey,pageSize,total`, 2 item, `firstDocId=9002` |
| contest | `ContestController` | GET `/codenavi/api/v1/contests` | 200, khóa `items,total`, `itemsCount=0`, `total=0` |
| game | `GameController` | GET `/codenavi/api/v1/game/map` | 200, khóa `levels,position,rank,totalStars,worlds`, 12 world, 99 level, vị trí `41` |
| identity | `AuthController` | GET `/codenavi/api/v1/auth/session` (Bearer) | 200, khóa `authenticated,domainId,permissions,roles,session,uid,user,username`, `authenticated=true`, `domainId=default`, `uid=101`, `username=tc10-learner` |
| judging | `JudgingController` | GET `/codenavi/api/v1/judging/capabilities` | 200, khóa `capabilities,contractVersion`, `capabilitiesCount=0`, `contractVersion=1` |
| leaderboard | `LeaderboardController` | GET `/codenavi/api/v1/leaderboard` | 200, khóa `generatedAt,items,projection,total`, `total=0`, `itemsCount=0`, `authoritativeRecords=0` |
| learning | `LearningController` | GET `/codenavi/api/v1/learning/preferences` (Bearer) | 200, khóa `ok,settings,updatedAt,version` |
| submission | `SubmissionController` | GET `/codenavi/api/v1/submissions` (Bearer) | 200, mảng 1 item, khóa item `createdAt,generation,lifecycle,memoryKiB,mode,pid,pillar,problemId,purpose,reasonCode,recordId,revisionId,runtimeId,score,sequence,stars,timeMs,verdict`, `pid=9002`, `purpose=submit`, `lifecycle=queued` |
| support | `SupportController` | GET `/codenavi/api/v1/support/tickets` (Bearer) | 200, khóa `items,limit` |
| system | `SystemController` | GET `/codenavi/api/v1/system/routes` | 200, khóa `backend,groups,mongodb`, `backend=spring-boot-kotlin-postgresql17`, `mongodb=false`, 13 nhóm |
| tutor | `TutorController` | GET `/codenavi/api/v1/tutor/capabilities` | 200, khóa `contractVersion,llmDispatchAllowed,maxLimit,pillars,productionStaticHintsOnly,requiresAuthentication,retrieval`, `contractVersion=1`, `retrieval=lexical_vi`, 4 pillar, `requiresAuthentication=true` |

Mẫu bổ sung cho tutor search: POST `/codenavi/api/v1/tutor/search` với Bearer trả 200, khóa `contractVersion,count,items,pillar`, `count=0`. Quét an toàn mẫu đo được: `routeGroupSecretOccurrences=0`, `routeGroupPrivateKeyHits=0`, `learnerResponseSecretOccurrences=0`, `learnerResponsePrivateKeyHits=0`, `submissionResponsesNoSourceFields=true` (mọi response trừ chi tiết chủ sở hữu), `submissionDetailOwnerSourceVisible=true`, `submissionResponsesNoPrivateFields=true`.

## Nhật ký đã lọc và kiểm soát bí mật

- Log stdout/stderr của Spring được quét sau toàn bộ probe (gồm cả luồng bàn giao mới): 0 lần xuất hiện mật khẩu DB, 0 `sessionSecret`, 0 raw session id (15 giá trị gồm cả sid gieo và sid lạ), 0 CSRF token (14 giá trị), 0 chuỗi Bearer token (6 token), 0 mật khẩu thử nghiệm (5 giá trị); `serviceHandoff.filteredLogs.allZero=true`.
- JSON bằng chứng chuẩn được quét lại: 12 cờ sanitization (`containsDbPassword`, `containsSessionSecret`, `containsRawSessionId`, `containsCsrfToken`, `containsBearerToken`, `containsProbePassword`, `containsLoopbackPort`, `containsContainerName`, `containsHostPath`, `containsTimestamp`, `containsRecordId`, `containsSubmissionSource`) đều `false`.
- Dọn dẹp trong `finally`: dừng tiến trình Spring, xóa đúng container ID riêng, xóa thư mục tạm; 0 container còn sót theo tiền tố `codenavi-tc10sess-`.

## Bằng chứng kiểm thử Spring và kiểm chứng cây sạch

- Bộ kiểm thử Gradle chạy tay trên cây sạch `git archive HEAD` (đã áp các đề xuất sửa đổi của Phase 10, JDK 24, `--no-daemon --max-workers=1 --offline`): lệnh `gradlew.bat test :architecture-tests:test :contract-tests:test :app:integrationTest --console=plain` **exit 0**; **70/70 pass, 0 fail, 0 error, 0 skip** sau lát cắt worker handoff Phase 16: unit **9/9** (4 tệp), architecture **14/14** (2 tệp), contract **6/6** (2 tệp), integration **41/41** (13 tệp, PostgreSQL 17 Testcontainers, gồm `WorkerHandoffIntegrationTest`); 0 container còn sót sau lần chạy.
- Audit tự thân không chạy Gradle (`gradleSuiteThisAudit=NOT_RUN`, `serviceHandoff.springTestEvidence.auditRunsGradle=false`); kết quả Gradle ở trên là lần chạy tay được ghi rõ trong tài liệu này. Audit ghi `springTestSourceInventory` tất định từ nguồn: 97 tệp kiểm thử, 96 tệp có `@Test`, 289 phương thức `@Test` — architecture 3 tệp/19 phương thức, contract 5/14, integration 32 tệp/79 phương thức (31 tệp có test), unit 57/177.
- `node infra/release/spring-session-phase10-audit.mjs` sinh lại `infra/release/spring-session-phase10-evidence-v1.json` chuẩn LF, `schemaVersion=spring-session-phase10-evidence-v1`, `invariantsOK=true`, `completionOK=false`, 25 invariant đều `true`, 0 container sót.
- `node --test --test-concurrency=1 tests/infra/spring-session-phase10.test.mjs` kiểm bằng chứng chuẩn, kiểm bộ đánh giá từ chối **453** biến thể sửa dữ liệu (gồm mọi trường service handoff mới), rồi chạy lại audit sống và so khớp từng trường với bằng chứng đã commit (3/3 pass, 0 fail, 0 skip).
- Các cổng bắt buộc khác: `tests/infra/folder-layout.test.mjs`, `tests/contracts/api-evolution-tc22.test.mjs`, `infra/scripts/gates/boundaries.mjs` và `infra/scripts/gates/check-doc-links.mjs docs/spring-session-phase10.md` đều exit 0.

## Khoảng trống và mục còn mở (lý do giữ `completionOK=false`)

- **OIDC đăng nhập vẫn thiếu; đặt lại mật khẩu/rate-limit/email đã có trong mã nguồn**: 0 mapping bước đăng nhập OIDC (`oidcLoginEndpointMappings=0`) — mapping `oidc` duy nhất là `GET /codenavi/api/v1/auth/oidc/providers` (liệt kê provider, không phải đăng nhập); 3 mapping password/change|forgot|reset; bộ lọc rate-limit (`WriteRateLimitFilter`, 11 tham chiếu); 23 tham chiếu lưu/xác minh email và `POST /codenavi/api/v1/auth/email/verify`. Ba năng lực sau được ghi nhãn `IMPLEMENTED_SOURCE_*_HTTP_NOT_PROBED` (đo trong mã nguồn, audit này không gọi HTTP cho chúng). Đăng nhập HTTP chỉ phục vụ domain `default`, chưa có header chọn domain đa tenant.
- **Phase 12**: đã có API mẫu HTTP thật cho auth/session/bookmark/history/Nộp bài đầy đủ, replay idempotency, xung đột, chi tiết record, chạy mẫu và game run/map/profile/weekly; **chưa** chạy đăng nhập thật trên thiết bị Android, chưa đồng bộ hai thiết bị thật (`androidRealDeviceSync=NOT_RUN`) — các phần này thuộc Phase 12/13, không nằm trong phạm vi audit cục bộ.
- **Phase 15**: `/codenavi/api/v1/system/routes` khai báo 13 nhóm; quét nguồn thấy 20 lớp `@RestController` gồm 18 API công khai (`AccountLifecycleController`, `AdminUserController`, `AuditController`, `AuthController`, `AuthoringController`, `CatalogController`, `ContestController`, `ContestSubmissionController`, `GameController`, `JudgingController`, `LeaderboardController`, `LearningController`, `OpenApiAndMetricsController`, `SubmissionController`, `SupportController`, `SystemController`, `TutorController`, `WebStaticController`) và 2 cầu worker nội bộ `InternalCertificationController`, `InternalJudgingWorkerController`; cả 13/13 nhóm đã có controller HTTP công khai (`groupsWithoutPublicHttpController=[]`) và đều có mẫu GET thật trả 200 (`groupSampleCount=13`, `allGroupSamplesHttp200=true`).
- **Không chạy lại trong audit này**: GitHub Actions CI (`NOT_RUN_CI`), sandbox Linux bên ngoài (`NOT_RUN_EXTERNAL_SANDBOX`), cụm Patroni HA/staging thật (`NOT_RUN`), nghiên cứu người dùng (`NOT_RUN_HUMAN_STUDY`), chứng nhận G6 (`NOT_RUN`), worker Go/Python ngoài tiến trình thật (`NOT_RUN`), hoàn tất chấm bài qua worker/judge (`NOT_RUN`).

## Phân loại phạm vi và các mục NOT_RUN

- Nhãn phạm vi: `real-local-spring-boot-postgresql17-http`; nhãn tính năng `IMPLEMENTED_VERIFIED_HTTP`, `ENFORCED_ON_PROBED_ENDPOINTS`, `LOGIN_ROTATES_COOKIE_SESSION`, `NATIVE_LOGIN_ISSUES_CODENAVI_API_BEARER`; nhãn bàn giao `HTTP_HANDOFF_SAMPLES_VERIFIED_ANDROID_SYNC_NOT_RUN` (Phase 12), `HTTP_HANDOFF_SAMPLES_VERIFIED_ALL_13_GROUPS` (Phase 15); nhãn tính năng có trong mã nguồn `IMPLEMENTED_SOURCE_ROUTE_PRESENT_HTTP_NOT_PROBED` (OIDC provider discovery), `IMPLEMENTED_SOURCE_REFERENCED_BURST_HTTP_NOT_PROBED` (rate-limit), `IMPLEMENTED_SOURCE_REFERENCED_PERSISTENCE_NOT_PROBED` (lưu/xác minh email); nhãn khoảng trống `NOT_IMPLEMENTED` (đăng nhập OIDC).
- `NOT_RUN_CI` chạy GitHub Actions; `NOT_RUN_EXTERNAL_SANDBOX` sandbox Linux bên ngoài; `NOT_RUN` cụm Patroni HA/staging thật.
- `NOT_RUN_HUMAN_STUDY` nghiên cứu người dùng; `NOT_RUN` chứng nhận G6.
- `NOT_RUN` thiết bị Android thật, đồng bộ hai thiết bị thật, đăng nhập thật trên ứng dụng Android; `NOT_RUN` worker Go/Python ngoài tiến trình; bàn giao hoàn tất Phase 12/15 phụ thuộc các mục trên.

## Cập nhật sau audit (lát cắt worker Spring Phase 16)

- Bộ Gradle Spring đã được chạy lại trong lát cắt [spring-worker-handoff-phase16.md](spring-worker-handoff-phase16.md) trên cây hiện tại: unit 9/9, architecture-tests 14/14, contract-tests 6/6, `:app:integrationTest` 41/41 trên Testcontainers PostgreSQL 17 (`postgres:17-alpine`), `:app:bootJar` thành công; audit HTTP thật mới trên container `postgres:17` riêng đạt 3/3 test Node và 0 container sót. Audit Phase 10 gốc cũng chạy lại sống trong lát cắt này (`tests/infra/spring-session-phase10.test.mjs`) và tái lập đúng bằng chứng đã commit (3/3 pass). Các kết quả này bổ sung bằng chứng kiểm thử Spring nhưng **không thay thế** phép đo HTTP phiên/đăng nhập của audit gốc ở trên.
- Mục Phase 10 “Bàn giao dịch vụ thật cho 12 và 15, API mẫu, nhật ký đã lọc và bằng chứng kiểm thử Spring” **vẫn giữ mở**: chưa có đăng nhập/đồng bộ trên thiết bị Android thật (`NOT_RUN`), chưa chạy GitHub Actions (`NOT_RUN_CI`), chưa có luồng nộp bài đầy đủ cho Phase 12 trong phạm vi lát cắt worker và vẫn còn `NOT_RUN` Patroni HA/staging, sandbox Linux ngoài, nghiên cứu người dùng, G6. OIDC đăng nhập vẫn `NOT_IMPLEMENTED`; đặt lại mật khẩu/rate-limit/xác minh email đã hiện diện trong mã nguồn với nhãn `IMPLEMENTED_SOURCE_*` (audit này không gọi HTTP cho chúng).
