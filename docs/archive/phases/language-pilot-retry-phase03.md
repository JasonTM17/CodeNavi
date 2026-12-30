<!-- layout: historical -->

# Thử lại đúng lượt, không trùng điểm, tách dữ liệu theo domain và quay lại phiên bản trước (Phase 03)

Tài liệu ghi lại kết quả đo ngoại tuyến trên cây trích xuất sạch `HEAD` cho mục "Thử lại đúng lượt, không trùng điểm, dữ liệu tách theo domain và có thể quay lại phiên bản trước". Bằng chứng canonical nằm tại `infra/release/language-pilot-retry-phase03-evidence-v1.json`, sinh bởi `infra/release/language-pilot-retry-phase03-audit.mjs`; hồi quy tự động nằm tại `tests/infra/language-pilot-retry-phase03.test.mjs`. Audit không đọc thư mục kế hoạch hay `.git`; mọi lệnh chạy trên cây trích xuất sạch, không dùng cây làm việc có tệp sửa.

## Phạm vi đo

- Runtime đo là API Node tham chiếu (Node 24) trên cây trích xuất sạch `HEAD`; không chạy máy chủ Spring.
- HTTP thật qua `createApp` (`apps/api/src/app.ts`) lắng nghe `127.0.0.1` cổng tạm (port 0, audit tự khẳng định cổng khác `8888`), kho dữ liệu `MemoryStore` (`apps/api/src/platform/store.ts`), `devLocal=false`, `worker=false`, không seed sẵn đề.
- Bộ chấm là fixture cục bộ `system_design` / `sysdesign_sim` đăng ký qua `service.registerExecutor` công khai; không phải sandbox thật hay mạng thật.
- Tài khoản học viên đăng ký + xác minh email qua HTTP thật; vai trò tác giả/quản trị dùng lớp phủ `authenticate` theo header thử nghiệm.
- Không dùng Mongo sản xuất, không dùng Docker, không dùng cổng `8888`, không gọi mạng ngoài, không chạm cây làm việc sản xuất.

## 1. Thử lại đúng lượt và không trùng điểm

Kịch bản dùng hai học viên thật trong cùng domain `phase03retry` và hai đề `system_design` đã công bố (mã đề 1 và 2). Học viên đối chứng nộp một lượt duy nhất trên đề 1; học viên thử lại nộp đúng khóa/nội dung trên đề 1, chạy xong tác vụ tới AC 3 sao, rồi gửi lại đúng khóa/nội dung đó 3 lần.

| Hạng mục | Kết quả đo |
| --- | --- |
| Đối chứng nộp một lần (đề 1) | HTTP 202, `counted=true`, `runsUsed=1`, `limit=50`; sau khi chấm: AC, `finished`, 3 sao; hồ sơ `totalStars=3`, `runsUsed=1`; bản đồ đề 1 = 3 sao, đề 2 = 0 sao; điểm tuần = 3 |
| Lượt đầu học viên thử lại (đề 1, khóa K1) | HTTP 202, `counted=true`, `runsUsed=1`, `limit=50`, `recordId` khác lượt đối chứng; hàng đợi trước chấm: 1 dòng game run, 1 bản ghi, 1 thao tác, 1 tác vụ cho bản ghi (tổng tác vụ 2); sau chấm: AC, `finished`, 3 sao |
| Gửi lại đúng khóa/nội dung lần 1, 2, 3 (sau khi đã `finished`) | Cả 3 lần đều HTTP 202, cùng `recordId` gốc, `counted=false`, `runsUsed=1`, `limit=50`; sau mỗi lần vẫn đúng 1 dòng game run, 1 bản ghi, 1 thao tác, 1 tác vụ cho bản ghi (tổng tác vụ 2); hồ sơ vẫn `totalStars=3`, `runsUsed=1`; bản đồ vẫn 3/0 sao; điểm tuần vẫn 3; bảng xếp hạng vẫn 2 dòng với dòng người xem `{hạng 1, solved 1, submissions 1, accepted 1, tỷ lệ 100}`; chi tiết bản ghi vẫn AC 3 sao |
| So khớp thử lại với đối chứng | Bằng nhau tuyệt đối: `totalStars` hồ sơ 3 = 3; `runsUsed` 1 = 1; `totalStars` bản đồ 3 = 3; mảng cấp độ bản đồ bằng nhau; điểm tuần 3 = 3; dòng bảng xếp hạng người xem bằng nhau (solved/submissions/accepted/rank/rate) |
| Cùng khóa K1 nhưng khác nội dung (topology khác) | HTTP 409 `IDEMPOTENCY_CONFLICT`; vẫn 1 game run/1 bản ghi/1 thao tác/1 tác vụ; bản ghi gốc vẫn AC 3 sao; `totalStars=3`, `runsUsed=1` |
| Lượt nộp khác thật sự (đề 2, khóa K2, topology tham chiếu) | HTTP 202, `counted=true`, `runsUsed=2`, `limit=50`, `recordId` khác cả lượt đầu và đối chứng; sau chấm AC 3 sao; `totalStars` tăng 3 → 6 (đúng +3), đề 1 = 3 sao, đề 2 = 3 sao; điểm tuần 6, số cấp độ đã giải 2; bảng xếp hạng vẫn 2 dòng/tổng 2, dòng người xem solved 1 → 2, submissions 1 → 2, accepted 1 → 2 |
| Gửi lại qua `POST` đường nộp bài (học viên đối chứng, đề 2, khóa K3) | Lần đầu HTTP 202, `queued`, `recordId` khác lượt game run; hàng đợi: 1 game run, 2 bản ghi, 2 thao tác, 1 tác vụ cho bản ghi (tổng tác vụ 4); sau chấm AC 3 sao, hồ sơ `totalStars=6`, `runsUsed=1` (đường nộp bài không tiêu lượt game) |
| Gửi lại đường nộp bài 3 lần sau khi `finished` | Cả 3 lần HTTP 202, cùng `recordId`, `finished`, AC, 3 sao; vẫn 1 game run/2 bản ghi/2 thao tác/1 tác vụ cho bản ghi (tổng tác vụ 4); hồ sơ vẫn `totalStars=6`, `runsUsed=1`; bảng xếp hạng người xem vẫn solved/submissions/accepted = 2/2/2 |
| Đổi nội dung đường nộp bài cùng khóa | HTTP 409 `IDEMPOTENCY_CONFLICT`; số dòng không đổi; bản ghi vẫn AC 3 sao, `totalStars=6` |
| Tổng cuối kịch bản | Học viên thử lại: 2 game run, 2 bản ghi, 2 thao tác, `totalStars=6`; học viên đối chứng: 1 game run, 2 bản ghi, 2 thao tác, `totalStars=6`; tổng tác vụ 4 (không nhân bản tác vụ) |

Không có đường thử lại nào cộng thêm sao, lượt hay dòng bảng xếp hạng; lượt nộp khác thật sự chỉ cộng sao một lần.

## 2. Tách dữ liệu theo domain

Kịch bản dùng **một `MemoryStore` dùng chung** tiêm vào hai thực thể `createApp` độc lập với `domainId` khác nhau (`phase03iso-a` và `phase03iso-b`), mỗi thực thể nghe cổng tạm riêng trên `127.0.0.1`. Hai domain cố tình trùng tên đăng nhập `isolearner` (cùng uid số 1 do bộ đếm uid theo domain) và trùng mã đề số 1 nhưng nội dung khác nhau.

| Hạng mục | Domain A (trước khi B ghi) | Domain B (trước khi B ghi) |
| --- | --- | --- |
| Danh mục đề công khai | HTTP 200, tổng 1, 1 mục, tiêu đề/statement/revision thuộc A | HTTP 200, tổng 0, 0 mục |
| Đọc đề theo mã trước khi B có đề riêng | HTTP 200, đề A | HTTP 404 `PROBLEM_NOT_FOUND` |
| Danh sách revision tác giả trước khi B có đề | HTTP 200, 1 mục thuộc A | HTTP 404 `PROBLEM_NOT_FOUND` |
| Dòng kho dùng chung | problems A=1/B=0/tổng 1; publications A=1/B=0/tổng 1; revisions A=1/B=0/tổng 1 | (cùng kho chung) |

Sau khi B tạo và công bố đề riêng (cũng nhận mã đề số 1, revision khác A):

| Hạng mục | Kết quả đo |
| --- | --- |
| Trùng mã đề khác domain | `domainAProblemIdIsOne=true`; `domainBProblemIdSameNumberAsDomainA=true`; revision hai domain khác nhau |
| Đọc đề A trên A / đọc đề B trên B | Cả hai HTTP 200; A trả tiêu đề/statement/revision A (không phải B); B trả tiêu đề/statement/revision B (không phải A) |
| Danh mục mỗi domain | A tổng 1/1 mục revision A; B tổng 1/1 mục revision B |
| Danh sách revision tác giả | A: 1 mục, chứa revision A, không chứa revision B; B: 1 mục, chứa revision B, không chứa revision A |
| Đọc revision chéo domain trên B | Xem trước: HTTP 404 `REVISION_NOT_FOUND`; đọc riêng: HTTP 404 `REVISION_NOT_FOUND` |
| Danh tính | Đăng ký cùng tên cả hai domain: HTTP 201/201; xác minh email 200/200; cùng uid số 1; dòng người dùng A=1/B=1/tổng 2 |
| Cookie phiên của A gửi sang B | `GET` phiên: HTTP 200 nhưng `authenticated=false`; `GET` hồ sơ game: HTTP 401 `AUTHENTICATION_REQUIRED` |
| Lượt game của A (2 thiết kế khác nhau trên đề 1) | Lượt 1: 202, `counted=true`, `runsUsed=1`, AC 3 sao; lượt 2: 202, `counted=true`, `runsUsed=2`, AC 3 sao; hồ sơ A `totalStars=3`, `runsUsed=2`; bản đồ A 3 sao; bảng xếp hạng A tổng 1/1 dòng, người xem `{solved 1, submissions 2, accepted 2, tỷ lệ 100}` |
| Đọc bản ghi A từ B trước khi B ghi | Học viên B: HTTP 404 `RECORD_NOT_FOUND`; quản trị B (staff): HTTP 404 `RECORD_NOT_FOUND`; lịch sử nộp B: HTTP 200, tổng 0, 0 mục |
| Hồ sơ/bản đồ/bảng xếp hạng B trước khi B ghi | Hồ sơ `totalStars=0`, `runsUsed=0`; bản đồ 0 sao; bảng xếp hạng tổng 0, 0 dòng, không có dòng người xem |
| Lượt game của B trên đề B (cùng mã đề 1) | HTTP 202, `counted=true`, `runsUsed=1`, `limit=50`, `recordId` khác A, AC 3 sao |
| Hồ sơ/bản đồ/bảng xếp hạng B sau khi ghi | Hồ sơ `totalStars=3`, `runsUsed=1`; bản đồ 3 sao; bảng xếp hạng tổng 1/1 dòng, người xem `{solved 1, submissions 1, accepted 1, tỷ lệ 100}` |
| Domain A sau khi B ghi | Hồ sơ vẫn `totalStars=3`, `runsUsed=2`; bản đồ vẫn 3 sao; bảng xếp hạng không đổi; chi tiết bản ghi A vẫn AC 3 sao; đọc bản ghi A từ B vẫn 404 `RECORD_NOT_FOUND` |
| Dấu trang trùng cặp (pid=1, uid=1) | A bật `true` → A đọc `true`; B đọc trước khi bật `false`; B bật `true` → A vẫn `true`; A tắt `false` → A đọc `false`, B vẫn `true`; dòng dấu trang A=1/B=1/tổng 2 |
| Số dòng kho dùng chung theo domain | users 1/1/2; problems 1/1/2; publications 1/1/2; revisions 1/1/2; records 2/1/3; operations 2/1/3; game runs 2/1/3; bookmarks 1/1/2; tổng tác vụ 3 |

## 3. Quay lại phiên bản trước

Kịch bản dùng một domain riêng `phase03version`, một đề `system_design` (mã đề 1). Tác giả tạo/kiểm định revision, quản trị công bố; học viên thật nộp bài và chấm tới AC.

| Bước | Kết quả đo |
| --- | --- |
| Công bố revision 1 | Tạo HTTP 201 (`draft`), kiểm định HTTP 200 (`validated`), công bố HTTP 200 (`published`, đúng revision 1); danh mục công khai HTTP 200 đúng revision 1, tiêu đề/statement/starter của rev1; danh sách công khai tổng 1/1 mục; danh sách revision tác giả 1 mục `published`; dòng publication 1 dòng trỏ rev1 |
| Nộp bài theo revision 1 | HTTP 202, revision trong bản ghi là rev1; chấm xong AC, `finished`, 3 sao; hồ sơ `totalStars=3`, `runsUsed=0`; bản ghi lưu revision 1, digest hex SHA-256 64 ký tự; lịch sử tổng 1/1 mục rev1; tổng bản ghi domain 1 |
| Tạo và công bố revision 2 | Tạo HTTP 201 (`draft`, revision khác rev1), kiểm định HTTP 200 (`validated`), công bố HTTP 200 (`published`, đúng revision 2); danh mục công khai HTTP 200 chuyển sang rev2 (không còn rev1), tiêu đề/statement/starter rev2; danh sách công khai rev2; publication vẫn 1 dòng nhưng trỏ rev2; kho revision 2 dòng (cả hai `published`); danh sách revision 2 mục chứa cả rev1 và rev2 |
| Bản ghi cũ sau khi chuyển sang rev2 | Đọc chi tiết HTTP 200, revision vẫn rev1, AC, `finished`, 3 sao; bản ghi lưu giữ nguyên revision 1, digest, mã nguồn, vòng đời, phán quyết, thế hệ; lịch sử tổng 1 mục rev1; hồ sơ vẫn `totalStars=3` |
| Đọc lại revision cũ sau rev2 | Xem trước rev1 HTTP 200 đúng revision 1/tiêu đề rev1; xuất công khai rev1 HTTP 200 đúng revision 1/tiêu đề rev1 |
| Nộp bài mới theo rev1 khi rev2 đang hiệu lực | HTTP 409 `REVISION_CHANGED`; tổng bản ghi domain vẫn 1 |
| Quay lại rev1 bằng cách công bố lại rev1 | HTTP 200 (`published`, đúng revision 1); danh mục công khai HTTP 200 trở lại rev1 (không phải rev2), đúng tiêu đề/statement/starter rev1; danh sách công khai rev1; publication 1 dòng trỏ rev1; kho revision vẫn 2 dòng (cả hai `published`); danh sách revision 2 mục chứa cả hai |
| Bản ghi cũ sau khi quay lại rev1 | Chi tiết HTTP 200, revision rev1, AC, `finished`, 3 sao; bản ghi lưu giữ nguyên revision 1 và digest; lịch sử tổng 1 mục rev1; hồ sơ vẫn `totalStars=3` |
| Đọc lại cả hai revision sau khi quay lại | Xem trước rev1 HTTP 200 tiêu đề rev1; xem trước rev2 HTTP 200 tiêu đề rev2 |
| Nộp bài mới sau khi khôi phục rev1 | HTTP 202 đúng revision 1, `recordId` khác bản ghi cũ; chấm xong AC, `finished`, 3 sao, đúng revision 1; tổng bản ghi domain 2; lịch sử tổng 2 mục chứa cả bản ghi cũ và mới, mọi mục đều revision 1; hồ sơ `totalStars=3`, `runsUsed=0` |
| Bất biến tổng hợp | Danh mục luôn theo con trỏ hiệu lực; publication luôn đúng 1 dòng; lịch sử revision giữ cả hai; bản ghi cũ luôn nhất quán; revision khôi phục nhận bài nộp mới; nộp bài cũ bị từ chối khi rev2 hiệu lực — tất cả `true` |

## Cổng kiểm chứng

Chạy trong cây trích xuất sạch `HEAD` (không có thư mục kế hoạch), chỉ chép 4 tệp mới của phiên này; các tệp nộp bài mới dùng LF và xuống dòng cuối.

| Lệnh | Kết quả đo |
| --- | --- |
| `node --test --test-concurrency=1 tests/infra/language-pilot-retry-phase03.test.mjs` | 6 test, 6 đạt, 0 lỗi, 0 hủy, 0 bỏ qua, 0 todo; mã thoát 0 |
| `node --test --test-concurrency=1 tests/infra/folder-layout.test.mjs tests/contracts/api-evolution-tc22.test.mjs` | 21 test, 21 đạt, 0 lỗi, 0 hủy, 0 bỏ qua, 0 todo; mã thoát 0 |
| `node infra/scripts/gates/boundaries.mjs` | 746 cạnh import nội bộ trên 312 tệp nguồn; 0 chu trình; 152 module API; 0 mồ côi; 24 collection đúng 1 chủ; 24 dòng kiểm kê; 21 dòng luật khớp 21 luật; mã thoát 0 |
| `node infra/scripts/gates/check-doc-links.mjs docs/language-pilot-retry-phase03.md` | 0 tham chiếu hỏng; mã thoát 0 |
| `node --test --test-concurrency=1 tests/api/authoring-conflict.test.ts` | 6 test, 6 đạt, 0 lỗi, 0 hủy, 0 bỏ qua, 0 todo; mã thoát 0 |
| `node --test --test-concurrency=1 tests/api/game-runs.test.ts` | 11 test, 11 đạt, 0 lỗi, 0 hủy, 0 bỏ qua, 0 todo; mã thoát 0 |

## Biên giới chưa kiểm chứng

- `NOT_RUN_SPRING_LIVE`: không chạy máy chủ Spring hay luồng live Spring; bằng chứng chỉ là API Node tham chiếu.
- `NOT_RUN_EXTERNAL_SANDBOX`: không chạy sandbox chấm mã ngoài; bộ chấm là fixture cục bộ trong tiến trình.
- `NOT_RUN_CI`: không chạy GitHub Actions từ xa.
- `NOT_RUN_HUMAN_STUDY`: chưa có nghiên cứu người dùng cho các luồng này.
- `PENDING_HUMAN`: chưa có chủ sản phẩm ký xác nhận.
- `NOT_RUN_G6_CERTIFICATION`, `NOT_RUN_SCREEN_READER`: không thuộc phạm vi đo của mục này.
- Không dùng Mongo sản xuất, Mongo nhúng, Docker, cổng `8888`, mạng ngoài hay đường biên main/worker; chỉ chạy Node tham chiếu với `MemoryStore` trên cây trích xuất sạch `HEAD`. Lỗi mạng thật và lỗi Spring/Mongo ngoài đều `NOT_RUN`.

## Kết luận

Bốn điều kiện của mục đều được đo offline trên HTTP thật với `MemoryStore` sạch `HEAD`: gửi lại đúng khóa/nội dung nhiều lần trả cùng bản ghi và không thêm dòng hay sao; lượt nộp khác thật sự chỉ cộng sao một lần; hai domain dùng chung một kho vẫn tách biệt đọc/ghi theo domain; công bố lại revision cũ đưa danh mục về nội dung cũ trong khi lịch sử revision và bản ghi cũ vẫn nhất quán. Các biên giới Spring sống, sandbox ngoài, CI và nghiên cứu người dùng vẫn giữ trạng thái chưa chạy như liệt kê ở trên.
