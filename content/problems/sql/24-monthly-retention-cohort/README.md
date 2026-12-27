# Tỷ lệ giữ chân cohort tháng kế tiếp (M+1)

Mỗi user trong signups thuộc đúng một cohort_month (YYYY-MM). Trả cohort_month, cohort_size, retained_users (số user duy nhất có hoạt động ở đúng tháng liền sau, kể cả qua giao thừa 12→01), và retention_pct làm tròn 2 chữ số.

## Kiểm định

Bốn bộ dữ liệu tự viết gồm một mẫu công khai và ba bộ biên. Tệp manifest chứa cả PostgreSQL và MySQL, lời giải tham chiếu và lời giải sai để phân biệt. Các bộ gắn `hidden` chỉ mô phỏng chính sách phản hồi; toàn bộ dữ liệu demo này đã công khai trong Git.

Trạng thái: **draft — native engine validation required**. Kết quả mong đợi được tính độc lập bằng Python; chưa phải bằng chứng chạy oracle PostgreSQL/MySQL. Chỉ xuất bản sau khi tất cả reference được AC và mutant bị từ chối trên engine thật.

Nguồn gốc: nội dung và dữ liệu tổng hợp viết riêng cho CodeNavi. License: AGPL-3.0-only theo repository.
