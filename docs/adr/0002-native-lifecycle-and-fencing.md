# ADR 0002 Native records và kết quả có thẩm quyền

> **Historical design record.** ADR này mô tả nền Hydro/adapter cũ và không còn là topology hiện hành. Source of truth hiện tại là ADR 0009, `docs/architecture-current.md` và source tại HEAD.


Trạng thái: chấp thuận thiết kế; integration và recovery gates phải kiểm chứng riêng.

## Phân tích thiết kế

Phân tích RecordModel, TaskModel và JudgeResultCallbackContext cho thấy native task bị xóa khi claim và callback chủ yếu dựa trên record ID; do đó reporter phải đi qua finalizer tin cậy (không lấy verdict từ harness), và identity record/domain/attempt/generation/lease/sequence phải được giữ nguyên qua HTTP worker.

CAS rồi gọi postJudge ngăn callback trùng ở luồng bình thường nhưng chưa an toàn nếu process chết giữa ghi kết quả và tăng counters. Đây là phản ví dụ từ các phép tăng counter trong source postJudge; khóa bộ nhớ không giải quyết được.

## Quyết định thiết kế

Native record là định danh bài nộp. Metadata codenavi giữ source/revision snapshot và generation. Reservation idempotency có unique key theo domain, user, action, operation key; cùng key khác payload phải conflict.

Cùng native task collection dùng type codenavi để tránh worker gốc tranh lấy job. Claim/progress/finalization kiểm tra generation, attempt, lease hash, thời hạn, sequence. Reconciler xử lý record chưa enqueue, lease hết hạn và retry hữu hạn. Cancel/rejudge fence attempt cũ trước khi truyền yêu cầu dừng đến executor.

Progress CodeNavi tính từ authoritative records, không tăng counter theo callback. Native contest scoring của mode mới chỉ bật sau khi bridge projection được kiểm thử. Yêu cầu contest V1 vẫn giữ nguyên và ghi blocked nếu chưa đạt, không chuyển sang phạm vi mở rộng.

Không phát raw record chứa source/private metadata vào native transports. Route và WS gốc cần guard cho CodeNavi records; public DTO dùng allowlist. Chỉ lưu hash lease trong record, token thuộc kênh nội bộ có xác thực.

## Kiểm chứng bắt buộc

Duplicate submit, conflict payload, hai worker claim, crash sau reservation/record/enqueue, lease expiry, duplicate callback, callback cũ sau rejudge, cancel/finish race, source/revision bất biến và cross-domain ACL. Kiểm tra native record và projection sau fault, không chỉ HTTP response.
