<!-- layout: historical -->

# Phase 40 · Contest, freeze và xếp hạng — bằng chứng đo trên clean HEAD

Tài liệu này ghi lại kết quả đo của Phase 40 trên cây `git archive HEAD` sạch, dùng `createApp` thật với
`MemoryStore` trong tiến trình, lắng nghe `127.0.0.1` cổng tạm thời (không phải `8888`), kèm executor
fixture xác định cho `stdin_stdout:javascript`. Không có Docker, không có Mongo ngoài, không có Spring live,
không có GitHub Actions CI, không có thiết bị thật hay TalkBack.

Nguồn bằng chứng máy đọc được: [contest-ranking-phase40-evidence-v1.json](../../../infra/release/contest-ranking-phase40-evidence-v1.json).
Kịch bản đo: [contest-ranking-phase40-audit.mjs](../../../infra/release/contest-ranking-phase40-audit.mjs).
Mô hình luật thuần: [contest-ranking-policy.mjs](../../../tests/spec-models/domain/contest-ranking-policy.mjs).
Kiểm thử: [contest-ranking-phase40.test.mjs](../../../tests/infra/contest-ranking-phase40.test.mjs).

## 1. Phạm vi và nhãn

- **Phạm vi đã đo:** `clean-HEAD offline local` — HTTP thật trên `createApp` + `MemoryStore`, domain thuần
  `apps/api/src/domain/contest.cjs`, module thuần web `tests/spec-models/domain/contest-ranking-policy.mjs` và
  `apps/web/src/domain/server-time.mjs`.
- **Nhãn chưa chạy:** `NOT_RUN_SPRING_LIVE`, `NOT_RUN_EXTERNAL_SANDBOX`, `NOT_RUN_CI`,
  `NOT_RUN_HUMAN_STUDY`, `NOT_RUN_DEVICE`, `NOT_RUN_SCREEN_READER`, `NOT_RUN` (G6),
  `PENDING_HUMAN` (chủ sở hữu chưa ký duyệt luật hòa đã chốt trong tài liệu).

## 2. Bảng thời gian chuẩn và `serverNow`

| Hạng mục | Kết quả đo | Ghi chú |
| --- | --- | --- |
| `GET` danh sách contest (guest) | 200, khóa phản hồi `items`, `total`; mọi item có `serverNow` dạng ISO UTC `YYYY-MM-DDTHH:mm:ss.sssZ` | 2 contest lúc đo; `listHasServerNow: true` |
| `GET` chi tiết contest (guest) | 200, có `serverNow` ISO UTC cùng định dạng | `detailNotEarlierThanList: true` |
| `GET` chi tiết contest (learner) | 200, có `serverNow` ISO UTC | `learnerDetailHasServerNow: true` |
| Sai lệch `serverNow` so với đồng hồ tiến trình tại thời điểm gọi | Trong ngưỡng 5000 ms cho cả danh sách và chi tiết | `listDeltaWithin5s: true`, `detailDeltaWithin5s: true` |
| Tạo contest với `startAt = 2030-01-01T10:00:00Z`, `endAt = 2030-01-01T11:00:00.000Z`, `freezeAt = 2030-01-01T10:30:00Z` (author) | 201; trả về và lưu đều `2030-01-01T10:00:00.000Z`, `2030-01-01T11:00:00.000Z`, `2030-01-01T10:30:00.000Z` | `allNormalizedToUtcIso: true`, 3 cờ lưu trữ UTC đều `true` |
| Gửi giờ kèm offset `+07:00` | `startAt` offset bị từ chối 400 `INVALID_CONTEST_START_AT`; `endAt` offset bị từ chối 400 `INVALID_CONTEST_END_AT` | Validator chỉ nhận dạng UTC `Z` chuẩn tắc |
| `freezeAt` bằng `endAt` | 400 `INVALID_CONTEST_FREEZE` | Cửa sổ freeze phải nằm trong `[startAt, endAt)` |
| Learner tạo contest | 403 `PERMISSION_DENIED` | Author và admin tạo được (201) |
| Neo đồng hồ `serverNow` khi thiết bị đổi giờ nền (mô hình web thuần) | `serverClockOffset` đổi từ `+1000` ms sang `-7505000` ms khi đồng hồ thiết bị nhảy +2h05m05s; sau bù, `serverNow` ước lượng vẫn `2026-12-28T10:00:00.000Z`; `countdown` còn đúng 300000 ms trước và sau cú nhảy | `countdownIgnoresDeviceClockShift: true`; luồng nền Android thật `NOT_RUN_DEVICE` |

`serverNow` trên danh sách nằm trong từng item contest (phản hồi danh sách chỉ có `items` và `total`), còn
chi tiết contest có `serverNow` ở cấp gốc. Cả hai dùng cùng bộ định dạng ISO UTC.

## 3. Biên thời gian ±1 ms và ma trận đóng TC-40

### 3.1. Trạng thái và cutoff thuần (`contest.cjs` đối chiếu mô hình chính sách)

| Mốc | `now = startAt - 1ms` | `now = startAt` | `now = startAt + 1ms` |
| --- | --- | --- | --- |
| `contestState` | `upcoming` | `running` | `running` |

| Mốc | `now = endAt - 1ms` | `now = endAt` | `now = endAt + 1ms` |
| --- | --- | --- | --- |
| `contestState` | `running` | `ended` | `ended` |
| `projectionCutoff` công khai (có `freezeAt`) | `frozen: true`, cutoff `freezeAt` | `frozen: false`, cutoff `endAt` | `frozen: false`, cutoff `endAt` |

| Mốc | `now = freezeAt - 1ms` | `now = freezeAt` | `now = freezeAt + 1ms` |
| --- | --- | --- | --- |
| `projectionCutoff` công khai | `frozen: false`, cutoff `endAt` | `frozen: true`, cutoff `freezeAt` | `frozen: true`, cutoff `freezeAt` |
| `projectionCutoff` quản trị (`includeFrozenOut = true`) | không đóng băng, cutoff `endAt` | không đóng băng, cutoff `endAt` | không đóng băng, cutoff `endAt` |

Trạng thái `archived` luôn trả `archived`. Mô hình chính sách cho cùng kết quả với domain ở mọi mốc trên.

### 3.2. Bảng biên đóng trên dịch vụ thật (contest cố định 2020-01-01)

Contest cố định có `startAt = 10:00Z`, `freezeAt = 11:00Z`, `endAt = 12:00Z`; record 301 AC lúc 10:10Z
(trước freeze), record 302 AC lúc 11:10Z (trong freeze), record 303 AC đúng 12:00:00.000Z (ngoài cửa sổ).
So sánh dịch vụ `contestScoreboard` với `computeScoreboard` của domain: 6 phép so sánh (3 mốc × công khai/quản trị),
0 sai khác.

| Mốc đóng | Trạng thái | Bảng công khai | Cutoff công khai | uid 302 công khai | uid 302 quản trị | uid 303 (đúng `endAt`) |
| --- | --- | --- | --- | --- | --- | --- |
| `endAt - 1ms` | `running` | `frozen: true` | `freezeAt` (11:00Z) | solved 0, attempts 0 | solved 1, attempts 1 | solved 0 |
| `endAt` | `ended` | `frozen: false` | `endAt` (12:00Z) | solved 1, attempts 1 | solved 1, attempts 1 | solved 0 |
| `endAt + 1ms` | `ended` | `frozen: false` | `endAt` (12:00Z) | solved 1, attempts 1 | solved 1, attempts 1 | solved 0 |

Record nhận đúng `endAt` bị loại ở cả ba mốc (biên phải mở). Bảng quản trị `?full=true` luôn đầy đủ và không
đóng băng.

### 3.3. Ma trận 3×3 TC-40 và các bề mặt thiếu

| Bề mặt | `endAt - 1ms` | `endAt` | `endAt + 1ms` | Trạng thái trên HEAD |
| --- | --- | --- | --- | --- |
| Bảng | Đã đo (3.2) | Đã đo (3.2) | Đã đo (3.2) | Có, `200` |
| Export | Không có endpoint | Không có endpoint | Không có endpoint | Thăm dò `GET .../export` (guest) và `GET .../scoreboard/export?full=true` (admin) đều 404 `ROUTE_NOT_FOUND` |
| Trang tiếp | Không có tham số phân trang | Không có tham số phân trang | Không có tham số phân trang | `?page=2&limit=1&cursor=tc40-page` trả 200 nhưng giữ nguyên toàn bộ 3 dòng như không có query; danh sách `?page=2&limit=1` cũng bị bỏ qua |

Kết luận TC-40: đã chạy 3/9 tổ hợp (bảng × 3 mốc đóng), 6/9 tổ hợp không thể chạy vì HEAD không có export
và không có phân trang bảng/điểm. `complete: false`; TC-40 phải giữ mở. Không có rò kết quả trên 3 tổ hợp bảng
đã đo (xem mục 5).

## 4. Đăng ký, quyền giải đáp và tách bảng thi/luyện tập

| Hành vi | Kết quả đo |
| --- | --- |
| Alice đăng ký lần đầu | 200, `registered: true`, `participantCount: 1` |
| Alice đăng ký lặp | 200, vẫn `participantCount: 1`, `joinedAt` giữ nguyên (idempotent) |
| Bob đăng ký | 200, `participantCount: 2` |
| Carol (chưa đăng ký) xem chi tiết / bảng | 200, `registered: false`; bảng chỉ có uid 201 và 202, không có Carol |
| Thí sinh đặt câu hỏi khi contest đang chạy | 201, `kind: question` |
| Thí sinh gửi `announcement` | 403 `PERMISSION_DENIED` |
| Admin gửi `announcement` | 201, `kind: announcement` |
| Người chưa đăng ký đặt câu hỏi | 403 `PERMISSION_DENIED`; `canAsk: false` |
| Thí sinh khác trả lời câu hỏi | 403 `PERMISSION_DENIED` |
| Admin trả lời | 200; trả lời lặp cùng nội dung 200; nội dung khác 409 `CLARIFICATION_ALREADY_ANSWERED` |
| Danh sách giải đáp | 200, 2 mục; người chưa đăng ký vẫn thấy câu trả lời công khai; thí sinh đã đăng ký có `canAsk: true` |

Tách bảng thi và luyện tập: bảng contest có khóa dòng
`attempts, displayName, lastAcceptedAt, penaltyMinutes, problems, rank, solved, uid`; bảng luyện tập
`/leaderboard/practice` có khóa `acceptanceRate, accepted, displayName, lastActivityAt, rank, solved, submissions, uid`.
Bảng luyện tập trả 200, `total: 2`, thứ tự uid `[204, 201]`, `projection.source: finished-public-submit-records`,
`replaySafe: true`; nội dung bằng `/leaderboard` (alias) sau khi bỏ `generatedAt`. Bảng contest chứa người
đã đăng ký dù chưa nộp bài (uid 202, attempts 0); bảng luyện tập không chứa người chưa nộp bài.

## 5. Snapshot đóng băng công khai vs quản trị, quét rò và chấm lại trong freeze

Contest đang chạy có `freezeAt` cách hiện tại 1 giây về trước, `endAt` cách 5 phút về sau. Dave (uid 204)
được gieo record AC trước `freezeAt`; Alice (uid 201) đăng ký rồi nộp bài thật (admission 202, `executeTask`
chạy executor fixture, record AC, `createdAt` sau `freezeAt`).

| Trường | Công khai (guest) | Quản trị `?full=true` (admin) |
| --- | --- | --- |
| HTTP | 200 | 200 |
| `frozen` | `true` | `false` |
| `cutoffAt` | bằng `freezeAt` | bằng `endAt` |
| `participantCount` / số dòng | 3 / 3 | 3 / 3 |
| `projection.authoritativeRecords` | 2 | 2 |
| Thứ tự uid / hạng | `[204, 201, 202]` — hạng `[1, 2, 2]` | `[204, 201, 202]` — hạng `[1, 2, 3]` |
| Dave (204) | solved 1, attempts 1, penalty 0 | solved 1, attempts 1, penalty 0 |
| Alice (201) | solved 0, attempts 0, penalty 0, cell solved `false` | solved 1, attempts 1, penalty 10, cell solved `true` |
| Bob (202) | solved 0, attempts 0 | solved 0, attempts 0 |

Thí sinh gọi `?full=true` bị 403 `PERMISSION_DENIED`; guest gọi `?full=true` cũng 403 `PERMISSION_DENIED`;
chủ contest hoặc staff có quyền `rejudge` mới đọc được bản đầy đủ.

Quét rò với 2 sentinel (recordId của bài bị ẩn và chuỗi đánh dấu trong source):

| Đầu ra công khai | Số sentinel rò |
| --- | --- |
| Bảng điểm công khai | 0 |
| Danh sách contest | 0 |
| Chi tiết contest | 0 |
| Danh sách giải đáp | 0 |
| Bảng luyện tập `/leaderboard/practice` (raw body) | 0 |

Tuy nhiên bảng luyện tập có tổng hợp theo người dùng và **có** tính bài bị ẩn trong tổng hợp: Alice xuất hiện
với `solved: 1`, `submissions: 1`, `accepted: 1` trong lúc bảng contest công khai đang ẩn bài này. HEAD không có
endpoint thông báo contest nào: thăm dò `GET .../contests/:id/notifications` trả 404 `ROUTE_NOT_FOUND`
(`notificationEndpointPresent: false`).

Chấm lại trong freeze qua HTTP thật: author gọi rejudge bị 403 `PERMISSION_DENIED`; admin gọi
`POST` rejudge trả 200, record chuyển `queued`, `generation: 2`, `verdict: null`; chạy task thế hệ 2 xong record
`finished`, `verdict: WA`, `generation: 2`; lịch sử `record.histories` có 1 snapshot. Kết quả sau rejudge:

| Bảng | `frozen` | Alice (201) | Ghi chú |
| --- | --- | --- | --- |
| Công khai | `true` | solved 0, attempts 0 | Vẫn ẩn hoàn toàn bài trong freeze |
| Quản trị `?full=true` | `false` | solved 0, attempts 1, cell solved `false` | Phản ánh verdict WA mới |
| Luyện tập sau rejudge | — | solved 0, submissions 1, accepted 0 | Tổng hợp luyện tập cập nhật theo record mới |

## 6. Dựng lại sau mở khóa so với nguồn

| Phép đo | Kết quả |
| --- | --- |
| Contest đang chạy ở trên, gọi `contestScoreboard` với `now = endAt + 1ms` (bơm đồng hồ) | `frozen: false`, cutoff `endAt`, 2 record nguồn, 0 sai khác so với `computeScoreboard` của domain; công khai bằng quản trị `?full=true` |
| Alice sau unfreeze (bản dựng lại) | solved 0, attempts 1, cell solved `false` (đúng verdict WA sau rejudge) |
| Dave sau unfreeze | solved 1, attempts 1 |
| Contest cố định đã kết thúc, gọi HTTP thật `GET` bảng công khai | 200, `frozen: false`, cutoff `2020-01-01T12:00:00.000Z`; 3 dòng uid `[301, 302, 303]`; uid 301 solved 1, uid 302 solved 1, uid 303 solved 0; so với domain tính từ record nguồn: 0 sai khác |
| Chi tiết contest cố định qua HTTP | 200, `state: ended` |

## 7. Luật hòa điểm, thứ tự ổn định và tách lọc theo người xem

Luật hòa hiện hành trong `docs/contest-projection.md` và comparator trong `apps/api/src/domain/contest.cjs`:

1. `solved` giảm dần.
2. Tổng `penaltyMinutes` tăng dần.
3. `lastAcceptedAt` sớm hơn đứng trước (giá trị null xếp sau).
4. `uid` tăng dần làm tie-break ổn định.

| uid | solved | penalty | lastAcceptedAt (phút sau start) | hạng | Ghi chú |
| --- | --- | --- | --- | --- | --- |
| 9 | 2 | 50 | 40 | 1 | Thắng theo solved |
| 8 | 1 | 25 | 5 | 2 | Cùng penalty 25 nhưng AC sớm hơn uid 4 (nhỏ hơn) |
| 4 | 1 | 25 | 25 | 2 | Cùng khóa `1:25` nên cùng hạng |
| 2 | 1 | 30 | 30 | 4 | Cùng khóa `1:30`, uid nhỏ đứng trước uid 6 |
| 6 | 1 | 30 | 30 | 4 | Cùng khóa `1:30` |
| 1 | 0 | 0 | null | 6 | Chưa AC, xếp cuối |

Thử 6 hoán vị khác nhau của mảng đăng ký và mảng record: mọi hoán vị cho cùng thứ tự uid
`[9, 8, 4, 2, 6, 1]` và cùng hạng `[1, 2, 2, 4, 4, 6]`; mô hình chính sách khớp domain. Cặp cùng khóa
`1:30` cho thứ tự `[2, 6]` (ID ổn định tăng dần).

Tách tính điểm khỏi lọc theo người xem: mô hình chính sách tách `selectVisibleRecords` (lọc theo cutoff
người xem) khỏi `computeStandingsFromRecords` (3 tham số, không nhận `now`/`includeFrozenOut`); với cùng dữ
liệu, hàm tính điểm cho ra đúng rows của domain khi truyền tập record công khai (1 record) hoặc quản trị
(2 record). Trên server sạch, `computeScoreboard` vẫn nhận `includeFrozenOut` và tính lại mỗi lần đọc, chưa có
bảng điểm cơ sở tách sẵn hay cache gắn phiên bản freeze.

Trạng thái cache của server sạch:

| Kiểm tra | Kết quả |
| --- | --- |
| `Cache-Control` bảng công khai / quản trị / danh sách / chi tiết | Đều `no-store` |
| `ETag` trên 4 phản hồi trên | Đều vắng (`null`) |
| Khóa phản hồi bảng điểm | `contestId, cutoffAt, frozen, generatedAt, participantCount, projection, rows, scoring` |
| Trường `freezeVersion` / `cacheKey` trong phản hồi | Không có |
| Gắn cache server với phiên bản freeze | Không có (`serverCacheVersionBindingPresent: false`) |
| Mô tả khóa phiên bản freeze trong mô hình chính sách | Ổn định cùng `freezeAt`, đổi khi `freezeAt` đổi hoặc bỏ trống |

## 8. Tổng hợp sáu mục Phase 40

| Mục | Kết luận đề xuất | Căn cứ |
| --- | --- | --- |
| 0. `serverNow`, chuẩn hóa giờ, luật hòa, đăng ký, quyền giải đáp, tách thi/luyện tập | Tick | Đo HTTP thật + domain + mô hình neo đồng hồ; thiết bị nền thật `NOT_RUN_DEVICE`; ký duyệt luật hòa `PENDING_HUMAN` |
| 1. Biên ±1 ms, chấm lại trong freeze, trang sau, export, trạng thái cache | Mở | Biên và rejudge đo được; không có export (404), không có phân trang, không có cache gắn phiên bản freeze |
| 2. Ẩn kết quả khỏi bảng/thông báo/tổng hợp; dựng lại sau mở khóa | Mở | Bảng contest ẩn và quét sentinel 0; nhưng bảng luyện tập tổng hợp có bài bị ẩn (`solved: 1`), HEAD không có endpoint thông báo; dựng lại 0 sai khác |
| 3. Tách tính điểm khỏi lọc người xem, luật hòa + ID ổn định, cache gắn phiên bản freeze | Mở | Thứ tự hòa + ID ổn định đo được; mô hình tham chiếu tách lọc được; server chưa tách và chưa có cache gắn phiên bản freeze |
| 4. TC-40 · 3 mốc đóng × bảng/export/trang tiếp, 9 tổ hợp, không rò | Mở | Chỉ 3/9 tổ hợp trên bảng; export/trang tiếp không tồn tại trên HEAD; 0 rò trên 3 tổ hợp đã đo |
| 5. Bàn giao bằng chứng · bảng thời gian chuẩn, snapshot công khai/quản trị, kết quả sau unfreeze | Tick | Tài liệu và JSON bằng chứng có đủ 3 phần; unfreeze đo bằng đồng hồ bơm trên contest đang chạy và HTTP thật trên contest cố định đã kết thúc (0 sai khác); chờ qua 5 phút tối thiểu trên cùng contest không chạy |

## 9. Ranh giới chưa chạy

- `NOT_RUN_SPRING_LIVE`: không chạy Spring thật; hợp đồng 09 chỉ đối chiếu qua Node clean HEAD.
- `NOT_RUN_EXTERNAL_SANDBOX`: không chạy sandbox Linux ngoài.
- `NOT_RUN_CI`: không có lần chạy GitHub Actions nào được quan sát.
- `NOT_RUN_HUMAN_STUDY` / `NOT_RUN_SCREEN_READER` / `NOT_RUN_DEVICE` / `NOT_RUN`: không có người học thật, trình đọc màn hình, thiết bị Android/emulator hay chứng nhận G6.
- `PENDING_HUMAN`: luật hòa đã ghi trong tài liệu và kiểm thử nhưng chưa có chữ ký duyệt của chủ sở hữu.
- Không dùng production Mongo, Docker, cổng `8888`, `adb` hay emulator; mọi HTTP chỉ bind `127.0.0.1` cổng 0.
