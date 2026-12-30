<!-- layout: historical -->

# Kiểm kê collection D8.A, quyền/lỗi/lặp khóa/ngày D8.B, tách Store D9.A và vòng đời/lọc công khai D9.C (Phase 03)

Tài liệu ghi lại kết quả đo lại trên cây trích xuất sạch `HEAD` cho bốn mục Phase 03: D8.A, D8.B, D9.A và D9.C, sau commit `2ea83af` và các commit tích hợp kế tiếp. Bằng chứng canonical nằm tại `infra/release/language-pilot-d8-d9-evidence-v1.json`, sinh bởi `infra/release/language-pilot-d8-d9-audit.mjs`; hồi quy tự động nằm tại `tests/infra/language-pilot-d8-d9.test.mjs`. Audit không đọc `.git` hay thư mục kế hoạch.

## Phạm vi đo

- Runtime HTTP: `createApp` trong `apps/api/src/app.ts`, `MemoryStore`, `127.0.0.1` cổng tạm thời (`port: 0`, kiểm tra khác `8888`), `devLocal: false`, tài khoản học viên thật được đăng ký và xác minh email, lớp `authenticate` theo header cho author/admin/guest/noperm.
- Máy chấm fixture D8.B/D9.C: executor `system_design:sysdesign_sim` cục bộ đăng ký qua `registerExecutor`, dùng cho validate/publish bài system design cố định và cho các nhánh AC/SE/lỗi kết quả.
- D8.B đổi ngày: gọi trực tiếp `GameContext.reserveRun` với đồng hồ cố định trên `MemoryStore` sạch `HEAD`; controller HTTP truyền `new Date()` nên không dùng HTTP cho mốc nửa đêm.
- D9.A: cùng một fixture cố định ghi vào `MemoryStore` (thứ tự thuận) và `MongoStore` (thứ tự đảo) trên `MongoMemoryServer` nhúng bản `7.0.24`; đây là mongod thử nghiệm nhúng, không phải Mongo sản xuất, và được dừng trong `finally`.
- Không chạy `apps/api/src/main.ts` hay `apps/api/src/worker.ts`; không dùng Docker, Mongo ngoài, Spring, sandbox ngoài, CI hay mạng ngoài.

## D8.A · Kiểm kê nơi mở và sử dụng collection của 9 nhóm

Bộ quét tĩnh đọc các tệp `.ts`/`.cjs`/`.mjs` trên cây sạch, bỏ `.git`, thư mục kế hoạch và `node_modules`; runtime là `apps/api/src` không phải test, fixture là mã trong `tests/`, `infra/`, `packages/`. Tổng đo được:

| Chỉ số | Giá trị |
| --- | --- |
| Nhóm nghiệp vụ | 9 |
| Collection nghiệp vụ khai báo trong `DATA_OWNERSHIP` | 24 |
| Collection hạ tầng ngoài 9 nhóm | 1 (`codenavi.ratelimits`) |
| Collection runtime phân biệt | 25 |
| Điểm mở `.collection(...)` trong repository của 9 nhóm | 24 |
| Điểm mở hạ tầng (`app.ts` cho rate limit) | 2 |
| Hằng số tên collection runtime | 1 (`RATE_LIMIT_COLLECTION`) |
| Điểm tham chiếu nội bộ trong `platform/store` | 10 |
| Thuộc tính collection công khai qua `CodeNaviService` | 17 |
| Tệp fixture quét | 391 |
| Điểm gọi `.collection(...)` trong fixture | 491 |
| Lượt nhắc tên collection runtime trong fixture | 833 |
| Collection chỉ xuất hiện ở fixture/test | 6 |

Phân bổ theo 9 nhóm (mỗi collection nghiệp vụ có đúng một nhóm sở hữu, một điểm mở trong `contexts/<nhóm>/repository`):

| Nhóm | Collection sở hữu | Điểm mở runtime | Thuộc tính service | Điểm gọi fixture | Tệp fixture | Lượt nhắc fixture |
| --- | --- | --- | --- | --- | --- | --- |
| `audit` | `codenavi.audit` | 1 | 1 | 20 | 9 | 57 |
| `authoring` | `codenavi.publications`, `codenavi.revisions` | 2 | 2 | 100 | 36 | 148 |
| `catalog` | `bookmarks`, `problems` | 2 | 2 | 40 | 28 | 105 |
| `contest` | `codenavi.contest.clarifications`, `codenavi.contest.registrations`, `codenavi.contests` | 3 | 3 | 20 | 8 | 32 |
| `game` | `codenavi.game.hintunlocks`, `codenavi.game.runs` | 2 | 2 | 68 | 6 | 75 |
| `identity` | `codenavi.auth.counters`, `codenavi.auth.emailtokens`, `codenavi.auth.externals`, `codenavi.auth.oidcstates`, `codenavi.auth.resets`, `codenavi.auth.sessions`, `codenavi.auth.users` | 7 | 0 | 45 | 10 | 73 |
| `judging` | `codenavi.executor.capabilities`, `tasks` | 2 | 2 | 19 | 13 | 56 |
| `leaderboard` | `codenavi.user.profiles` | 1 | 1 | 1 | 1 | 4 |
| `submission` | `codenavi.admission.locks`, `codenavi.operations`, `record.histories`, `records` | 4 | 4 | 170 | 36 | 272 |

Kiểm tra chủ sở hữu và tách runtime/fixture:

- `DATA_OWNERSHIP` trong `infra/scripts/gates/boundaries.mjs` có 24 dòng, khớp từng dòng với bảng `## Authoritative collections` của `docs/audit/database-inventory.md` (24 dòng); 0 lệch chủ.
- 24 điểm mở trong 9 nhóm đều nằm trong `repository/` và đúng chủ; 0 collection runtime thiếu chủ, 0 collection khai báo bị bỏ mở, 0 collection runtime thiếu trong tài liệu kiểm kê.
- Điểm mở tách khỏi nơi dùng lại tham chiếu: 10 điểm nội bộ của `platform/store` không tính là điểm mở của context; `CodeNaviService` công khai 17 thuộc tính collection (7 collection `codenavi.auth.*` của identity không đi qua service này).
- 6 collection chỉ thấy ở fixture/test: `codenavi.audit_preupgrade_probe`, `codenavi.future.inventory`, `codenavi.probe_undeclared` (test index Mongo), `sort.tasks`, `ttl.delayed`, `ttl.sessions` (test `MemoryStore`); 0 lần xuất hiện trong đường runtime.
- Tên ma `codenavi.contest_registrations` có 0 lần xuất hiện trong runtime; `codenavi.ratelimits` là collection hạ tầng ngoài 24 collection nghiệp vụ, không thuộc 9 nhóm.

## D8.B · Quyền trước giữ lượt, lỗi gửi/nhận, lặp khóa và chuyển ngày

### Quyền và kiểm tra trước khi giữ lượt

Mỗi ca bị từ chối được gửi tới endpoint nhận lượt chơi của Game và đo số dòng `codenavi.game.runs` sau phản hồi; tất cả để lại 0 dòng và hồ sơ học viên vẫn `runsUsed = 0`.

| Ca | HTTP | Mã lỗi | Dòng lượt sau | Ghi chú |
| --- | --- | --- | --- | --- |
| Khách chưa đăng nhập | 401 | `AUTHENTICATION_REQUIRED` | 0 | Chặn trước khi đọc thân |
| Thiếu quyền nộp | 403 | `PERMISSION_DENIED` | 0 | Chặn trước kiểm email |
| Email chưa xác minh | 403 | `EMAIL_VERIFICATION_REQUIRED` | 0 | Tài khoản thật chưa xác minh |
| Level không tồn tại | 404 | `PROBLEM_NOT_FOUND` | 0 | `levelId = 9999` |
| Topology sai định dạng | 400 | `INVALID_TOPOLOGY` | 0 | Không phải chuỗi |
| Revision cũ/không tồn tại | 409 | `REVISION_CHANGED` | 0 | Có giữ lượt tạm rồi hoàn khi nộp lỗi |

Sau 6 ca từ chối: 0 bản ghi, 0 tác vụ, 0 thao tác, `runsUsed = 0`. Gửi hợp lệ trả `202`, `quota.counted = true`, `runsUsed = 1`, `limit = 50`, tạo 1 dòng lượt, 1 bản ghi, 1 thao tác.

### Lỗi khi gửi và nhận kết quả

| Nhánh | HTTP nộp | Verdict | Mã lý do | Vòng đời | Có trường sao | Hold | Hồ sơ sau |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Executor ném lỗi hạ tầng | 202, counted | `SE` | `WORKER_FAILURE` | `finished` | Không | `settled: true`, `refs: 0`, gắn record | `runsUsed = 1`, `totalStars = 0`, map 0 sao |
| Executor trả object lỗi `{error, code}` | 202, counted | `SE` | `INVALID_WORKER_RESULT` | `finished` | Không | `settled: true`, `refs: 0` | `runsUsed = 2`, `totalStars = 0` |
| Đối chứng AC | 202, counted | `AC` | `TC03D8_FIXTURE_AC` | `finished` | Có, `stars: 3` | `settled: true`, `refs: 0` | `runsUsed = 3`, `totalStars = 3` |

Lượt lỗi không hoàn quota (`quotaRestored: false`), hold được chốt; nhánh `{error, code}` mô phỏng bằng executor fixture cục bộ, không phải lỗi mạng thật (`NOT_RUN` đường truyền mạng thật).

### Lặp khóa nhận lượt

| Ca | HTTP | Kết quả |
| --- | --- | --- |
| Gửi lại cùng khóa, cùng nội dung | 202 | Cùng `recordId`, `counted: false`, `runsUsed = 1`; vẫn 1 dòng lượt, 1 bản ghi, 1 thao tác |
| Cùng khóa, nội dung topology khác | 409 | Mã `IDEMPOTENCY_CONFLICT`; vẫn 1 dòng lượt, 1 bản ghi, 1 thao tác; bản ghi gốc `SE/finished` giữ nguyên |

### Chuyển ngày Việt Nam

| Mốc/khóa | Kết quả |
| --- | --- |
| `2026-03-03T16:59:59.999Z` (giữ lần đầu) | `dayKey = 2026-03-03`, `counted: true`, `runsUsed = 1`, hold `settled: false`, `refs: 1` |
| `2026-03-03T16:59:00.000Z` (cùng ngày, thiết kế trùng) | `counted: false`, `runsUsed = 1`, còn 1 dòng |
| `2026-03-03T17:00:00.000Z` (qua nửa đêm, cùng thiết kế) | `dayKey = 2026-03-04`, `counted: true`, `runsUsed = 1`; tổng 2 dòng qua 2 ngày |
| `progression.cjs` | `dayKeyOf` đổi `2026-03-03` → `2026-03-04` đúng mốc |
| Sổ mô hình web với `dayKey` sai | Ném mã `DAY_KEY_MISMATCH` |

Kết thúc kịch bản HTTP: 3 dòng lượt, 3 bản ghi, 3 thao tác, `runsUsed = 3`, `totalStars = 3`.

## D9.A · Trạng thái tách Store/quyền đọc và so khớp Memory với Mongo thử

Trạng thái tách tính năng ở `HEAD` (đọc mã sạch):

| Kiểm tra | Kết quả |
| --- | --- |
| Kiểu Store | `memory`, `mongo` |
| Phương thức `CollectionLike` | 9 phương thức, không có `aggregate` |
| `MemoryCollection` có `aggregate` | Không |
| `MongoStore` gọi `aggregate` của driver nội bộ | Có (dùng trong `catalogQuery`) |
| `SubmissionRecordReadPort` | 7 phương thức |
| `SubmissionAdmissionReadPort` | 1 phương thức |
| `ProblemReadPort` | 1 phương thức |
| Một `SubmissionRepository` cài cả hai cổng submission | Có |
| Ba kiểu hẹp `Pick<SubmissionRecordReadPort, ...>` | Có 3 kiểu được xuất trong `apps/api/src/platform/contracts/ports.ts`: `ContestRecordReadPort` (`scoreboardRecords`), `GameRecordReadPort` (`finishedCampaignRecords`, `weeklyCampaignRecords`), `LeaderboardRecordReadPort` (`finishedSubmitRecords`, `hasSolvedSubmission`, `hasSubmission`, `acceptedStarRows`) |
| Consumer nhận kiểu hẹp có tên | Có, cả 3 repository Contest/Game/Leaderboard nhận đúng tên kiểu hẹp tương ứng; 0 consumer nhận toàn bộ `SubmissionRecordReadPort`; 0 consumer nhận `CollectionLike` thô cho `records`/`problems` |
| Consumer còn nhận `ProblemReadPort` đầy đủ | Có, 1 tệp `apps/api/src/contexts/leaderboard/repository/leaderboard-repository.ts` |
| Kiểu `CatalogQueryPort` dùng chung | Có: `export interface CatalogQueryPort` trong `apps/api/src/platform/contracts/ports.ts` (cùng `CatalogQueryParams`, được tái xuất từ `apps/api/src/platform/store/types.ts`); `Store extends CatalogQueryPort`; `CatalogRepository implements ProblemReadPort, CatalogQueryPort`; `MemoryStore`/`MongoStore` dùng thuộc tính `catalogQuery: Store['catalogQuery']`. Tổng khai báo `catalogQuery(params: CatalogQueryParams)`: 1 (tại port), 0 tại `store/types.ts`, `memory-store.ts`, `mongo-store.ts` |
| Helper dựng upsert trong `MemoryCollection` | Có helper riêng `private upsertTarget(filter, update)` trong `apps/api/src/platform/store/memory-store.ts`, được `updateOne` và `findOneAndUpdate` gọi chung (2 điểm gọi, 1 điểm dựng `applyUpdate(target, update, true)`); hành vi giữ nguyên |

Đối chiếu cùng fixture (2 domain, 6 problem gồm bài ẩn và revision nháp, 6 revision, 6 publication, 4 bookmark, 8 record; ID và thời gian cố định; ghi thuận vào `MemoryStore`, ghi đảo vào `MongoStore`) trên `MongoMemoryServer 7.0.24`:

| Hạng mục so sánh | Số lượng | Kết quả Memory = Mongo |
| --- | --- | --- |
| Truy vấn catalog (`catalogQuery`: khách, học viên, trang đầu/cuối/rỗng, tag hoa thường, ký tự đặc biệt, tiêu đề có nháy, độ khó, mode, tiến độ, `includeHidden`, domain khác) | 14 | Đúng cả 14 |
| Phương thức cổng đọc submission (7 cổng `SubmissionRecordReadPort` + 3 kiểm tra tồn tại/khóa) | 10 | Đúng cả 10 |
| Đọc Game (`profile`, `map`, `weekly`) | 3 | Đúng cả 3 |
| Lệch | 0 | Không có |

Tổng kiểm chứng no-lệch: catalog khách/học viên domain `dA` có tổng 3, ID `[101, 102, 103]` (ẩn 104 và nháp 106 bị loại); trang cuối `[103]`, trang rỗng `[]`; tag `array` → `[101, 102]`; tag `literal.+` → `[101]`; tìm `QUOTED` → `[102]`; `includeHidden` chủ bài → `[101, 102, 103, 104]`; domain `dB` → `[201]`. Học viên uid 2: bài 101 `solved/bestStars 3/bookmarked true`, bài 102 `attempted/bestStars 0`, bài 103 `unattempted`. Game profile uid 2 có `totalStars = 6`, `runsUsed = 0`; weekly có 2 người chơi. Mongod nhúng đã dừng trong `finally` (`stoppedInFinally: true`), không dùng Mongo sản xuất.

Mục D9.A đã đóng đủ tiêu chí trên cây sạch `HEAD`: phần tách thu hẹp theo consumer bằng 3 kiểu `Pick` đạt, bằng chứng Memory/Mongo 14/14 + 10/10 + 3/3 đạt, kiểu `CatalogQueryPort` đã xuất và dùng chung (Store kế thừa, CatalogRepository cài, 1 khai báo gốc tại port thay vì 3 khai báo lặp ở store types và hai adapter), và helper dựng upsert trong `MemoryCollection` đã tách (1 điểm dựng, 2 điểm gọi). Evidence ghi `decision = "tick"`, `allProven = true`, `openGaps = []`.

## D9.C · Vòng đời ứng dụng, lọc kết quả công khai và tương thích điểm nhập

### Lọc kết quả công khai

Dùng 7 dấu kiểm tra đặt trong manifest system design (testcase ẩn id/input, reference solution, mutant solution, hidden wave id/title) và trong preview thô (hidden wave); gọi 10 yêu cầu HTTP bằng khách và học viên đã xác minh:

| Actor | Điểm cuối | HTTP | Rò dấu | Khóa cấm |
| --- | --- | --- | --- | --- |
| guest | danh sách catalog | 200 | 0 | [] |
| learner | danh sách catalog | 200 | 0 | [] |
| guest | chi tiết problem catalog | 200 | 0 | [] |
| learner | chi tiết problem catalog | 200 | 0 | [] |
| guest | leaderboard | 200 | 0 | [] |
| learner | leaderboard | 200 | 0 | [] |
| guest | leaderboard practice | 200 | 0 | [] |
| learner | leaderboard practice | 200 | 0 | [] |
| learner | chi tiết submission của chủ | 200 | 0 | [] |
| guest | chi tiết submission của chủ | 401 | 0 | [] |

Tổng: 10 yêu cầu, 0 rò dấu, 0 khóa cấm (`testcases`, `referenceSolutions`, `mutantSolutions`, `hiddenWaves`, `hiddenFaultSchedules`, `manifest`); leaderboard có 1 bản ghi công khai. Kiểm tra module `packages/contracts/src/preview-filter.cjs` (được `packages/contracts/index.cjs` tái xuất): `sanitizeSystemDesignPreview` bỏ hidden wave và hidden timeline (0 dấu rò, còn 1 wave công khai và 1 tick công khai); `sanitizeDesignPatternPreview` từ chối khóa ẩn lạ bằng `UNEXPECTED_FIELD` và từ chối `phaseC` khi purpose `run` bằng `HIDDEN_DATA_FORBIDDEN`.

### Vòng đời ứng dụng

| Ca | Kết quả |
| --- | --- |
| Đóng trước khi nghe cổng | `close()` resolve; `server.listening = false`; đóng lần hai resolve |
| Store được tiêm | `store.close` gọi 0 lần; `/healthz` trước đóng 200; cổng tạm khác 8888; sau đóng `server.listening = false`, kết nối bị từ chối; đóng lần hai resolve |
| Store do app sở hữu | `store.close` gọi đúng 1 lần sau hai lần đóng; `server.listening = false` |
| Bật worker (`worker: true`) | `close()` resolve; `server.listening = false` |

### Điểm nhập và tương thích gói

| Kiểm tra | Kết quả |
| --- | --- |
| Script gốc | Có `start`, `start:http`, `start:worker` |
| `apps/api/package.json` | `main: ./src/app.ts`, `type: module` |
| Phân giải `@codenavi/api` | Trỏ tới `apps/api/src/app.ts` |
| Import con `apps/api/src/app.ts` | Mã thoát 0, không timeout, xuất `SlidingRateLimiter`, `createApp` |
| `require('@codenavi/contracts')` | Phân giải được, 18 khóa xuất gồm `parseSubmissionRequest`, `sanitizeSystemDesignPreview`, `sanitizeDesignPatternPreview` |
| Import `bootstrap/judge/judge-runtime.ts` | Được; xuất `createJudgeRuntime`, `registerJudgeRoster` |
| Import `bootstrap/config/runtime-config.ts` | Được; xuất `PROCESS_ROLES`, `judgeServiceOptions`, `readRuntimeConfig` |
| Chạy `main.ts`/`worker.ts` | Không chạy trong audit (`mainEntryExecuted: false`, `workerEntryExecuted: false`) |

Cấu trúc tĩnh cho thấy `createApp` vẫn giữ `start`/`close` nhưng vòng đời đóng/mở đã tách sang module `apps/api/src/bootstrap/lifecycle.ts` (5 tệp bootstrap hiện có: `runtime-config.ts`, `campaign-catalog.ts`, `problem-seeder.ts`, `judge-runtime.ts`, `lifecycle.ts`). Thư mục gốc `packages/contracts` hiện có 6 tệp (`fixture-parity-v1.json`, `index.cjs`, `index.d.ts`, `package.json`, `tsconfig.json`, `version-lock-v1.json`) và bộ lọc preview đã tách thành `packages/contracts/src/preview-filter.cjs` được `index.cjs` tái xuất. Mục D9.C đã đóng đủ tiêu chí trên cây sạch `HEAD`: hành vi lọc công khai, vòng đời đóng/mở, tương thích điểm nhập và hai phần tách mã nguồn đều đạt. Evidence ghi `decision = "tick"`, `allProven = true`, `openGaps = []`.

## Biên giới chưa kiểm chứng

- `NOT_RUN_HUMAN_STUDY`: chưa có nghiên cứu người dùng cho các luồng này.
- `PENDING_HUMAN`: chưa có chủ sản phẩm ký xác nhận kết quả D9.A/D9.C và các ngoại lệ.
- `NOT_RUN_SPRING_LIVE`: không chạy server Spring hay luồng live Spring.
- `NOT_RUN_EXTERNAL_SANDBOX`: không chạy sandbox chấm mã ngoài; mọi máy chấm là fixture trong tiến trình.
- `NOT_RUN_CI`: không chạy GitHub Actions từ xa.
- `NOT_RUN_G6_CERTIFICATION`, `NOT_RUN_SCREEN_READER`: không kiểm chứng chứng nhận G6 hay trình đọc màn hình.
- `NOT_RUN`: lỗi mạng/vận chuyển thật; nhánh lỗi kết quả chỉ đo bằng object lỗi từ executor fixture cục bộ.
- Không dùng Mongo sản xuất; chỉ dùng `MemoryStore` và `MongoMemoryServer 7.0.24` nhúng đã dừng; không dùng Docker, cổng `8888` hay mạng ngoài; `main.ts`/`worker.ts` không được thực thi.
