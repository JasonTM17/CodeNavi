# ADR 0001 Mở rộng Hydro bằng addon

Trạng thái: chấp thuận thiết kế; runtime verification theo từng gate.

CodeNavi giữ nền Hydro b615eaaa70fdaadf075d11973d20bc61c0d0e3b4, lịch sử, license và native models. Các thư mục plugins/codenavi-*, modules/codenavi-*, services/codenavi-sql-worker, deploy/codenavi, tests/codenavi, examples/codenavi-problems, docs/codenavi phù hợp workspace hiện có.

Một backend mới sẽ tạo hai hệ thống user, session, bài nộp và hàng đợi, trái yêu cầu một nguồn dữ liệu có thẩm quyền. SQL worker chỉ thực thi và trả kết quả nội bộ; PostgreSQL/MySQL không lưu dữ liệu ứng dụng. Không thêm Prisma, JWT, Redis, BullMQ hoặc judge engine thay thế.

Platform specialist khảo sát models, routes, permissions và callbacks; algorithm specialist đối chiếu JudgeTask, sandbox và checker; SQL specialist xác nhận worker Python và hai driver native. Coordinator chấp thuận sau khi ghi rõ phần còn thiếu của upstream: revision bất biến, attempt fencing, harness có cấu trúc, SQL dispatch và public DTO.

Kiểm chứng bắt buộc: native AC/WA/TLE, function spike, PostgreSQL spike, tương thích producer/consumer, ACL và hidden privacy. Import thành công hoặc unit test pass không đóng gate runtime.

Chỉ sửa core khi có lỗi tái hiện hoặc thiếu điểm mở rộng được chứng minh. Patch phải có regression, lý do và đường cập nhật upstream. Không đổi nền để né lỗi cấu hình.
