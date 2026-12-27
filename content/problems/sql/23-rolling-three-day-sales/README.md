# Doanh thu trượt đúng 3 ngày lịch

Với mỗi sale_date xuất hiện trong daily_sales (mỗi ngày duy nhất), tính tổng amount trong đúng cửa sổ 3 ngày lịch [sale_date - 2 ngày, sale_date]. Ngày không có dữ liệu không được bỏ qua để lùi sang ngày cũ hơn.

## Kiểm định

Bốn bộ dữ liệu tự viết gồm một mẫu công khai và ba bộ biên. Tệp manifest chứa cả PostgreSQL và MySQL, lời giải tham chiếu và lời giải sai để phân biệt. Các bộ gắn `hidden` chỉ mô phỏng chính sách phản hồi; toàn bộ dữ liệu demo này đã công khai trong Git.

Trạng thái: **draft — native engine validation required**. Kết quả mong đợi được tính độc lập bằng Python; chưa phải bằng chứng chạy oracle PostgreSQL/MySQL. Chỉ xuất bản sau khi tất cả reference được AC và mutant bị từ chối trên engine thật.

Nguồn gốc: nội dung và dữ liệu tổng hợp viết riêng cho CodeNavi. License: AGPL-3.0-only theo repository.
