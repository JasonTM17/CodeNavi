# Tỷ lệ thanh toán ngay ở đơn hàng đầu tiên

Với mỗi customer_id, đơn đầu tiên được xác định theo ordered_on tăng dần, nếu trùng ngày chọn id nhỏ nhất. Trả customers (số khách) và paid_pct (tỷ lệ phần trăm đơn đầu tiên có status = paid, làm tròn 2 chữ số). Bảng rỗng thì trả rỗng.

## Kiểm định

Bốn bộ dữ liệu tự viết gồm một mẫu công khai và ba bộ biên. Tệp manifest chứa cả PostgreSQL và MySQL, lời giải tham chiếu và lời giải sai để phân biệt. Các bộ gắn `hidden` chỉ mô phỏng chính sách phản hồi; toàn bộ dữ liệu demo này đã công khai trong Git.

Trạng thái: **draft — native engine validation required**. Kết quả mong đợi được tính độc lập bằng Python; chưa phải bằng chứng chạy oracle PostgreSQL/MySQL. Chỉ xuất bản sau khi tất cả reference được AC và mutant bị từ chối trên engine thật.

Nguồn gốc: nội dung và dữ liệu tổng hợp viết riêng cho CodeNavi. License: AGPL-3.0-only theo repository.
