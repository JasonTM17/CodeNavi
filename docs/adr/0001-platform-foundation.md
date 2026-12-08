# ADR 0001 Mở rộng Hydro bằng addon

<!-- layout: historical — ADR là hồ sơ quyết định, không viết lại; phần thư mục đã bị ADR 0009 thay
     thế và được ghi rõ bằng banner bổ sung bên dưới. -->

Trạng thái: chấp thuận thiết kế; runtime verification theo từng gate.

> **Bổ sung trạng thái (08/12/2026):** phần *quyết định thư mục* của ADR này đã bị ADR 0009 thay thế.
> Nền Hydro vẫn là lineage dữ liệu và provenance (`b615eaaa…`), nhưng CodeNavi nay chạy
> standalone — không còn là plugin của Hydro — và layout đã đổi hai lần:
> `plugins/codenavi-* / modules/codenavi-* / services/codenavi-sql-worker / deploy/codenavi / tests/codenavi`
> (ADR 0001) → layout phẳng `backend/ · frontend/ · problems/ · services/sql-worker/` →
> taxonomy hiện tại `apps/api · apps/web · packages/judge-* · workers/sql · content/problems · infra`
> (ADR 0009). Các quyết định *thiết kế* của ADR này — một nguồn dữ liệu có thẩm quyền, không nhân
> bản user/session/queue, không Prisma/JWT/Redis/BullMQ, không judge engine thay thế — vẫn còn hiệu lực.
> Đường dẫn trong tài liệu này giữ nguyên chữ vì đó là lịch sử, không phải hướng dẫn hiện hành.

CodeNavi giữ nền Hydro b615eaaa70fdaadf075d11973d20bc61c0d0e3b4, lịch sử, license và native models. Các thư mục plugins/codenavi-*, modules/codenavi-*, services/codenavi-sql-worker, deploy/codenavi, tests/codenavi, examples/codenavi-problems, docs/codenavi phù hợp workspace hiện có.

Một backend mới sẽ tạo hai hệ thống user, session, bài nộp và hàng đợi, trái yêu cầu một nguồn dữ liệu có thẩm quyền. SQL worker chỉ thực thi và trả kết quả nội bộ; PostgreSQL/MySQL không lưu dữ liệu ứng dụng. Không thêm Prisma, JWT, Redis, BullMQ hoặc judge engine thay thế.

Thiết kế xác minh models, routes, permissions, callbacks, JudgeTask, sandbox/checker và worker Python với hai driver native, đồng thời bổ sung các thành phần còn thiếu của nền: revision bất biến, attempt fencing, harness có cấu trúc, SQL dispatch và public DTO.

Kiểm chứng bắt buộc: native AC/WA/TLE, function spike, PostgreSQL spike, tương thích producer/consumer, ACL và hidden privacy. Import thành công hoặc unit test pass không đóng gate runtime.

Chỉ sửa core khi có lỗi tái hiện hoặc thiếu điểm mở rộng được chứng minh. Patch phải có regression, lý do và đường cập nhật upstream. Không đổi nền để né lỗi cấu hình.
