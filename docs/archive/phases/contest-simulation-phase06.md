<!-- layout: historical -->

# Mô phỏng cuộc thi Phase 06 (06I): đóng băng bảng điểm, nộp sát hạn và sửa đề

Bằng chứng cho mục 06I được sinh lại trên cây giải nén `git archive HEAD` sạch bằng:

- Mô hình thuần: `tests/spec-models/domain/contest-simulation-model.mjs` (0 import, 0 DOM toàn cục).
- Audit HTTP thật: `infra/release/contest-simulation-phase06-audit.mjs`.
- Bằng chứng chuẩn (JSON LF, newline cuối): `infra/release/contest-simulation-phase06-evidence-v1.json`.
- Kiểm thử: `tests/infra/contest-simulation-phase06.test.mjs`.

Máy chủ dùng `createApp` thật trên `127.0.0.1` cổng tạm thời (không dùng cổng `8888`), `MemoryStore` trong tiến trình, cookie phiên + CSRF + `Origin`, tài khoản tiêm qua header theo đúng mẫu audit sạch HEAD. Trình chấm dùng fixture `stdin_stdout:python` trong tiến trình (xác định AC cho lời giải tham chiếu, WA cho mutant), đăng ký qua registry capability công khai; đây không phải sandbox thật.

## Dòng thời gian mô phỏng

Chu kỳ cuộc thi tối thiểu theo `apps/api/src/domain/contest.cjs` là 5 phút (`MIN_DURATION_MS = 300000`), nên cửa sổ được đặt sát biên thay vì ngắn hơn 5 phút.

| Bước | Sự kiện | Kết quả đo được |
| --- | --- | --- |
| 1 | Tác giả tạo 3 đề qua HTTP, validate, admin xuất bản | 201/200/200 cho cả 3 đề; trạng thái `draft` → `validated` → `published` |
| 2 | Admin tạo contest F (đóng băng): `startAt = t0 − 295s`, `freezeAt = t0 + 2.5s`, `endAt = t0 + 8s` | 201, `state = running`, `scoring = acm`, `canManage = true` |
| 3 | Admin tạo contest D (sát hạn): thời lượng đúng 300000 ms, `endAt = tD + 5s` | 201, `state = running`, `freezeAt = null` |
| 4 | Học viên thử tạo contest | 403 `PERMISSION_DENIED` |
| 5 | A, B đăng ký F; C đăng ký D | 200; `participantCount` lần lượt 1, 2, 1 |
| 6 | A nộp đề P1 bản rev1 trước freeze | 202, chấm xong AC, `createdAt < freezeAt` |
| 7 | C nộp đề P2 bản rev1 trước end D | 202, AC, `createdAt` nằm trong `[startAt, endAt)` |
| 8 | Chờ qua `freezeAt` của F (F vẫn `running`), B nộp P1 rev1 sau freeze trước end | 202, AC, `createdAt >= freezeAt` và `< endAt` |
| 9 | Bảng công khai F trong lúc đóng băng | 200, `frozen = true`, cutoff = `freezeAt`; A solved 1/attempts 1; B solved 0/attempts 0, ô P1 `solved=false`, `attempts=0`, `acceptedAt=null`; `projection.authoritativeRecords = 2` |
| 10 | Bảng đầy đủ của admin F (`full=true`) trong lúc đóng băng | 200, `frozen = false`, cutoff = `endAt`; B solved 1/attempts 1, ô P1 `solved=true`, `attempts=1` |
| 11 | Học viên B gọi `full=true` trên F | 403 `PERMISSION_DENIED` |
| 12 | Tạo contest E (đang chạy, 1 giờ), A đăng ký, nộp P3 rev1 | 201; 200; 202, AC; bảng E solved 1/attempts 1 |
| 13 | Sửa đề P3 khi E đang chạy: tác giả tạo nháp rev2, validate, admin xuất bản | 201 `draft` (catalog vẫn rev1), 200 `validated`, 200 `published`; catalog và chi tiết E chuyển tiêu đề rev2 |
| 14 | Record cũ sau sửa đề | Vẫn `revisionId` rev1, nguồn rev1, digest rev1, AC, finished |
| 15 | Nộp mới P3 bằng rev2 | 202, AC, record mới gắn rev2/nguồn rev2/digest rev2; record cũ vẫn rev1 |
| 16 | Bảng E sau sửa đề | 200; solved 1/attempts 1 (AC thứ hai sau khi đã giải bị bỏ qua khi replay), phạt không đổi; `authoritativeRecords = 2`; kho có 2 record finished, không mất dữ liệu |
| 17 | Chờ qua `endAt` của F và D | Chi tiết cả hai `state = ended` |
| 18 | Bảng công khai F sau end | 200, `frozen = false`, cutoff = `endAt`; B solved 1/attempts 1, ô P1 `solved=true`; `authoritativeRecords = 2` khớp 2 record finished trong cửa sổ; bảng admin `full=true` khớp từng dòng với bảng công khai |
| 19 | Bảng D sau end trước khi nộp muộn | 200, solved 1/attempts 1, `authoritativeRecords = 1` |
| 20 | C nộp P2 rev1 sau end D | 202 (cổng nộp không chặn theo contest ở HEAD), AC, `createdAt >= endAt`; bảng D không đổi, `authoritativeRecords` vẫn 1; kho có 2 record finished nhưng chỉ 1 trong cửa sổ |
| 21 | Học viên D đăng ký D sau end | 409 `CONTEST_ENDED` |

Tổng cộng 57 yêu cầu HTTP, 0 lỗi 5xx. Không có marker dữ liệu riêng tư nào (input/expected ẩn, lời giải tham chiếu, mutant) xuất hiện trong bảng công khai, bảng admin, chi tiết contest, bảng E, catalog đề hay chính tệp bằng chứng (6 bộ đếm rò rỉ đều bằng 0).

## Nộp sát hạn: hành vi hợp đồng đo được ở HEAD

- Nộp trước `endAt` (bản ghi có `createdAt` trong `[startAt, endAt)`) được nhận 202, chấm AC và được tính trên bảng điểm.
- Nộp sau `endAt` vẫn được cổng nộp nhận 202 và chấm xong AC vì `POST` nộp bài ở HEAD không gắn với cuộc thi; tuy nhiên replay bảng điểm chỉ đọc bản ghi trong `[startAt, endAt)`, nên bản ghi muộn bị loại khỏi bảng xếp hạng và không làm đổi thứ hạng.
- Đăng ký sau `endAt` bị từ chối 409 `CONTEST_ENDED` (trạng thái contest đã `ended`).

## Sửa đề khi cuộc thi đang chạy

- Tạo revision nháp không thay con trỏ đang hoạt động; chỉ sau khi validate và xuất bản thì catalog, chi tiết contest và con trỏ hoạt động mới trỏ sang rev2.
- Bản ghi nộp cũ giữ nguyên `revisionId`, nguồn và digest rev1 trước và sau khi rev2 được xuất bản, kể cả sau khi có bản ghi mới.
- Bản ghi nộp mới gắn rev2; bảng điểm replay theo `pid` và thời điểm nên vẫn giữ solved 1/attempts 1, phạt không đổi, không mất bản ghi và không có lỗi máy chủ.

## Quy tắc của mô hình thuần

| Hàm | Quy tắc |
| --- | --- |
| `phaseAt` | `archived` ưu tiên; `upcoming` khi `now < startAt`; `ended` khi `now >= endAt`; `frozen` khi đang chạy và `now >= freezeAt`; còn lại `running`. Biên ±1ms: `startAt` đã chạy, `freezeAt` đã đóng băng, `endAt` đã kết thúc. |
| `projectionView` | Chỉ đóng băng khi không phải chế độ xem đầy đủ, có `freezeAt`, `now >= freezeAt` và `now < endAt`; cutoff là `freezeAt` khi đóng băng, ngược lại là `endAt`. |
| `isRecordVisible` / `filterVisibleRecords` | Bản ghi hiển thị khi `createdAt >= startAt`, `createdAt < endAt` và `createdAt < cutoffAt`; lọc không làm biến đổi mảng đầu vào. |
| `clockGuard` | Tính chênh lệch máy chủ theo trung điểm gửi/nhận; từ chối `serverNow` hỏng, đồng hồ client hỏng, round-trip vượt ngưỡng hoặc lệch tuyệt đối vượt `maxSkewMs` (đúng bằng ngưỡng vẫn tin cậy). |
| `deadlineDecision` | Đăng ký mở khi contest chưa lưu trữ và `timestamp < endAt`; bản ghi tính điểm khi `startAt <= timestamp < endAt`; tại `endAt − 1ms` vẫn mở, tại `endAt` đóng cả hai. |
| `recordBinding` / `verifyEditMapping` | Kiểm tra record cũ giữ revision/nguồn gốc, record mới gắn revision mới, con trỏ hoạt động là revision mới và hai revision khác nhau; trả danh sách vi phạm. |
| `findForbiddenMarkers` / `leakCheck` | Quét đệ quy mọi chuỗi lồng nhau và báo các marker cấm; danh sách marker rỗng hoặc chuỗi rỗng không báo nhầm. |

## Phạm vi và giới hạn

- Phạm vi đã chứng minh: `clean-HEAD offline local HTTP createApp (127.0.0.1 port 0, MemoryStore) + deterministic in-process python stdin_stdout fixture executor + pure contest simulation model`.
- Đã chứng minh: cả ba phần của 06I (bảng điểm đóng băng rồi mở sau khi hết giờ, nộp trước/sau hạn với luật đăng ký và cửa sổ replay đo thật, sửa đề khi cuộc thi đang chạy với bảo toàn record cũ/mới) trên HTTP thật ở cây sạch HEAD, kèm mô hình thuần và kiểm thử tự động.
- `NOT_RUN_SPRING_LIVE`: không chạy máy chủ Spring thật.
- `NOT_RUN_EXTERNAL_SANDBOX`: không chạy sandbox Linux bên ngoài hay trình chấm Go thật; chỉ dùng fixture trong tiến trình.
- `NOT_RUN_CI`: không chạy GitHub Actions; chỉ chạy cục bộ trên cây giải nén HEAD sạch.
- `NOT_RUN_HUMAN_STUDY`: không có nghiên cứu người dùng hay thao tác tay.
- `PENDING_HUMAN`: chờ chủ dự án ký xác nhận.
- Không chạm MongoDB production, Docker ngoài, `adb`, thiết bị/emulator, cổng `8888` hay cây làm việc bẩn.
