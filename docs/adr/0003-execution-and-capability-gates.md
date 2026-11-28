# ADR 0003 Cách ly thực thi và chứng nhận capability

Trạng thái: chấp thuận thiết kế; runtime verification theo dõi riêng.

Expected results và reference nằm ngoài sandbox. Harness cùng process với source không đáng tin: result.json, stdout và mọi field đều phải được trusted checker xác thực. Int64 dùng tagged decimal string; compile và runtime đều có giới hạn.

SQL worker Python dùng PostgreSQL/MySQL native. AST parser, role chỉ đọc và deadline là lớp bổ sung; process/container riêng, network containment, filesystem quota và cleanup tạo ranh giới thực thi. Mỗi dataset có môi trường sạch; oracle chạy riêng với mức hạn quyền tương đương author code.

SQL comparator ở trusted worker. Bag giữ multiplicity; ordered giữ toàn chuỗi; ties giữ thứ tự nhóm. Decimal không qua float; tolerant bag matching dùng ghép cặp đầy đủ trong ngân sách. Chấm toàn bộ bounded output, độc lập preview.

Capability bắt đầu chưa chứng nhận. Không quảng cáo supported chỉ vì có harness/driver. Publish certificate gắn digest revision, fixtures, checker và runtime thực sự chạy; thay nội dung làm mất hiệu lực chứng nhận.

Round 1: SQL owner đề xuất TCP private network hoặc Unix socket; coordinator yêu cầu topology không mâu thuẫn với network=none. Round 2: chọn Unix socket riêng theo job, DB container không network. Docker control chỉ ở judge host/worker nội bộ, không mount vào web. Bind mount phải dùng cùng đường dẫn host đã cấu hình; kiểm isolation/cleanup trước tái sử dụng.

Thiếu Docker/cgroup phải trả blocked/failure, không chuyển sang subprocess trên web host. Không giả AC hoặc runtime sẵn sàng.
