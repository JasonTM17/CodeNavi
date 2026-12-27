# Tỷ lệ vi phạm SLA theo hàng đợi hỗ trợ

Một ticket bị tính vi phạm SLA nếu closed khác yes, hoặc minutes_open là NULL, hoặc minutes_open lớn hơn nghiêm ngặt sla_limit. Đúng bằng sla_limit vẫn đạt. Trả queue, breached và breach_pct làm tròn 2 chữ số.

## Kiểm định

Bốn bộ dữ liệu tự viết gồm một mẫu công khai và ba bộ biên. Tệp manifest chứa cả PostgreSQL và MySQL, lời giải tham chiếu và lời giải sai để phân biệt. Các bộ gắn `hidden` chỉ mô phỏng chính sách phản hồi; toàn bộ dữ liệu demo này đã công khai trong Git.

Trạng thái: **draft — native engine validation required**. Kết quả mong đợi được tính độc lập bằng Python; chưa phải bằng chứng chạy oracle PostgreSQL/MySQL. Chỉ xuất bản sau khi tất cả reference được AC và mutant bị từ chối trên engine thật.

Nguồn gốc: nội dung và dữ liệu tổng hợp viết riêng cho CodeNavi. License: AGPL-3.0-only theo repository.
