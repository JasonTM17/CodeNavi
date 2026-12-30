<!-- layout: historical -->

# Chuẩn hóa payload, tra biên nhận sau reload và TC-03 đồng thời (Phase 03)

Tài liệu ghi lại hành vi đo được trên HTTP thật của `createApp` sạch tại `HEAD`, dùng `MemoryStore` được tiêm vào và executor `sysdesign_sim` chạy trong tiến trình. Bằng chứng canonical nằm tại `infra/release/admission-idempotency-phase03-evidence-v1.json`, sinh bởi `infra/release/admission-idempotency-phase03-audit.mjs`; kiểm chứng tự động nằm tại `tests/infra/admission-idempotency-phase03.test.mjs`.

## Phạm vi đo

- Server: `createApp` trong `apps/api/src/app.ts`, `devLocal: true`, `worker: false`, `judgeRoster: true`, nghe HTTP trên `127.0.0.1` cổng tạm thời (`port: 0`, đã khẳng định khác `8888`).
- Dữ liệu: `MemoryStore` được tiêm qua tùy chọn `store`; không dùng Mongo ngoài, Docker, Spring hay sandbox ngoài.
- Bài toán: revision giả lập phát hành từ manifest `content/problems/system-design/01-viral-blog-launch/problem.json`, `problemId = 103`, revision `tc03-phase03-rev-sd-01`.
- Executor: `sysdesign_sim` thật trên mã sạch `HEAD`; `executeTask` được gọi thủ công một lần cho tác vụ đã xếp hàng.

## 1. Chuẩn hóa payload trước so trùng

Mã server tại `HEAD` giải mã JSON, kiểm tra đúng tập khóa bằng `parseSubmissionRequest` trong `packages/contracts/index.cjs`, rồi tính fingerprint bằng `domain.digest({ purpose, ...request })`. Hàm `canonicalJson` sắp xếp khóa đối tượng theo thứ tự code unit UTF-16, giữ nguyên thứ tự mảng, biểu diễn `-0` thành `-0.0` và băm SHA-256 trên văn bản canonical. Chuỗi `source` được giữ nguyên từng byte; khoảng trắng bên trong chuỗi `source` là khác biệt ngữ nghĩa và không bị xóa.

Hai yêu cầu HTTP thật được gửi với cùng `idempotencyKey` nhưng thân JSON khác thứ tự khóa và khác khoảng trắng xuất hiện:

| Luồng | Lần 1 | Lần 2 (tương đương) | Bản ghi / tác vụ / thao tác sau cả hai |
| --- | --- | --- | --- |
| `POST /codenavi/api/v1/submissions` | `202`, `queued`, `verdict: null`, `recordId` hợp lệ | `202`, cùng `recordId`, cùng trạng thái | `1` bản ghi, `1` tác vụ, `1` thao tác |
| `POST /codenavi/api/v1/submissions/runs` | `202`, `queued`, `verdict: null`, `recordId` hợp lệ | `202`, cùng `recordId`, cùng trạng thái | tăng `1` bản ghi, `1` tác vụ, `1` thao tác so với trước luồng; tổng sau hai luồng là `2/2/2` |

Fingerprint SHA-256 canonical của luồng submit là `9a47ee1f6d326a1635584e9b0f13c1699ee809bd22733e426763abf34323fbf1`; của luồng run là `ca050a6b292b5f5dc42a552c21d50636ca5e9ab69b70e15f9821dbb27f96c2c5`. Cả hai khớp giữa mô hình thuần, `domain.digest` của server, trường `fingerprint` trong `codenavi.operations` và trường `codenavi.requestFingerprint` trên bản ghi. Hàng thao tác có `keyHash`, `recordId`, `readyAt` và đã xóa `pendingRecord`; bản ghi giữ nguyên `source`. Hành vi này chỉ khẳng định chuẩn hóa cú pháp JSON và thứ tự khóa trước khi so trùng; không khẳng định chuẩn hóa khoảng trắng trong `source`, không thử nhánh `input` tùy chỉnh của bài toán thuật toán.

## 2. Ghi dấu thao tác và tra biên nhận sau reload

Kịch bản dùng một `MemoryStore` dùng chung cho hai lần tạo ứng dụng:

1. Ứng dụng thứ nhất nhận `POST /codenavi/api/v1/submissions` với khóa `tc03-phase03-reload-submit-key-0001`, trả `202`. Trạng thái lưu là `1` bản ghi, `1` tác vụ, `1` thao tác, `0` lịch sử, `0` khóa admission.
2. Đóng ứng dụng thứ nhất, tạo ứng dụng thứ hai trên cùng `MemoryStore` đó. Trước mọi yêu cầu mới, số dòng vẫn là `1/1/1/0/0`.
3. Session cookie cũ được phân giải lại thành công trên ứng dụng thứ hai; CSRF token được trả về.
4. Tra biên nhận trước khi gửi lại: `GET /codenavi/api/v1/submissions/<recordId>` trả `200`, đúng `recordId`, `lifecycle: queued`, `source` khớp bản gốc; `GET /codenavi/api/v1/submissions?problemId=103` trả `total: 1`.
5. Gửi lại đúng khóa và nội dung: `POST /codenavi/api/v1/submissions` trả `202` với cùng `recordId`; số dòng sau khi tra biên nhận và sau khi gửi lại vẫn là `1/1/1/0/0`. Không tăng bản ghi, tác vụ hay thao tác.

Nhãn phạm vi bắt buộc là `shared-in-memory-store-simulated-reload-not-disk-restart`. Đây là mô phỏng reload ở mức vòng đời ứng dụng trên cùng backing store trong bộ nhớ; không chứng minh khởi động lại tiến trình với đĩa hoặc Mongo.

## 3. TC-03: hai lượt đồng thời cùng khóa, đổi nội dung bị từ chối

Hai yêu cầu HTTP được gửi thật sự đồng thời bằng `Promise.all` tới `POST /codenavi/api/v1/submissions` với cùng khóa `tc03-phase03-concurrent-key-0001` và cùng nội dung. Một wrapper `MemoryStore` được tiêm qua tùy chọn `store` của `createApp` giữ hai lời gọi đầu tiên tới `codenavi.operations.findOne` cho đúng `keyHash` cho đến khi cả hai yêu cầu cùng tới barrier: đo được `2` người tới, tối đa `2` lượt đọc trước khóa, barrier mở khi đủ hai. Cấu hình `maxPendingPerUser: 1`.

Kết quả đo:

| Kiểm tra | Kết quả |
| --- | --- |
| Hai phản hồi đồng thời | cả hai `202`, `lifecycle: queued`, `verdict: null`, cùng một `recordId` 24 ký tự hex |
| Bản ghi / tác vụ / thao tác sau cặp đồng thời | `1` bản ghi, `1` tác vụ logic, `1` thao tác, `0` lịch sử, `0` khóa admission còn lại |
| Quota người dùng (`maxPendingPerUser = 1`) | `occupied` từ `0` lên `1` (`activeRecords = 1`, `pendingOperations = 0`), tức chỉ chiếm một suất |
| Khóa mới khác trong lúc quota đầy | `429`, mã `USER_QUEUE_QUOTA_EXCEEDED`; số dòng và quota không đổi |
| Gửi lại cùng khóa trước khi xử lý xong | `202`, cùng `recordId`; số dòng và quota không đổi |
| Đổi nội dung `source` hợp lệ nhưng khác bản gốc | `409`, mã `IDEMPOTENCY_CONFLICT`; không thêm bản ghi/tác vụ/thao tác; `fingerprint`, `recordId`, `source`, trạng thái `queued` của bản gốc không đổi; đọc lại bản gốc trả `200` với `source` gốc |
| Chạy tác vụ thật một lần bằng `executeTask` | bản ghi `finished`, `verdict: AC`, `stars: 3`, `source` gốc; quota hoạt động về `0` |
| Gửi lại cùng khóa sau khi bản ghi kết thúc | `202`, cùng `recordId`, trả bản ghi `finished/AC/3 sao`; số dòng vẫn `1/1/1`, không tăng bản ghi, tác vụ hay thao tác |

Vì `worker: false` và `executeTask` được gọi thủ công, hàng `tasks` của lượt trúng vẫn còn đúng `1` dòng logic; không có vòng worker nào khác tiêu thụ thêm tác vụ. Kiểm tra bảo toàn quota dùng mô hình thuần đều đạt: cặp đồng thời có delta `records/jobs/operations/quotaUsed = 1/1/1/1`; gửi lại trước và sau khi kết thúc có delta `0/0/0/0`.

## 4. Mô hình thuần trên web

`tests/spec-models/domain/idempotency-receipt-model.mjs` không import và không dùng DOM toàn cục:

- `canonicalJson` sắp xếp khóa đối tượng, giữ thứ tự mảng, giữ `-0` thành `-0.0`, từ chối `undefined`, số không hữu hạn, chu kỳ và đối tượng không phải plain object.
- `normalizePayload`, `normalizeSerializedPayload` chuẩn hóa đối tượng hoặc chuỗi JSON thô trước khi so sánh.
- `fingerprintPayload`, `fingerprintSerializedPayload` nhận hàm băm đồng bộ tùy chọn (ví dụ SHA-256 hex); mặc định dùng FNV-1a 64-bit thuần để kiểm thử xác định.
- `classifyReceipt` cho ba trạng thái `new`, `replay_same`, `conflict_changed_payload`; `evaluateIdempotencyAttempt` và `evaluateSerializedAttempt` chuẩn hóa trước rồi mới quyết định trạng thái.
- `checkQuotaConservation` kiểm tra đồng thời delta bản ghi, tác vụ, thao tác và quota so với số lượt tiếp nhận mới; lượt gửi lại hoặc xung đột phải có delta bằng `0`.

## 5. Biên giới chưa kiểm chứng

- `NOT_RUN_SHARED_MEMORY_STORE_ONLY`: độ bền khi khởi động lại tiến trình trên đĩa hoặc Mongo; chỉ chứng minh hai vòng đời ứng dụng dùng chung một `MemoryStore` được tiêm.
- `NOT_RUN`: Mongo ngoài và đồng thời nhiều tiến trình trên Mongo.
- `NOT_RUN_SPRING_LIVE`: server Spring và luồng live của Spring.
- `NOT_RUN_EXTERNAL_SANDBOX`: sandbox chấm mã ngoài; audit dùng `sysdesign_sim` trong tiến trình.
- `NOT_RUN_CI`: chạy GitHub Actions từ xa.
- `NOT_RUN`: thiết bị vật lý, TalkBack và trình đọc màn hình.
- `PENDING_HUMAN`: xác nhận vận hành cho độ bền sản xuất, chính sách lưu giữ biên nhận và phê duyệt của chủ sản phẩm.
