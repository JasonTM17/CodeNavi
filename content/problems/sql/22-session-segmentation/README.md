# Đếm số phiên truy cập (30 phút không hoạt động)

Mỗi phiên mới bắt đầu tại lượt click đầu tiên của user hoặc khi khoảng nghỉ so với lượt trước lớn hơn nghiêm ngặt 30 phút (1800 giây). Đúng 30 phút vẫn thuộc cùng một phiên. Trả user_id và session_count.

## Kiểm định

Bốn bộ dữ liệu tự viết gồm một mẫu công khai và ba bộ biên. Tệp manifest chứa cả PostgreSQL và MySQL, lời giải tham chiếu và lời giải sai để phân biệt. Các bộ gắn `hidden` chỉ mô phỏng chính sách phản hồi; toàn bộ dữ liệu demo này đã công khai trong Git.

Trạng thái: **draft — native engine validation required**. Kết quả mong đợi được tính độc lập bằng Python; chưa phải bằng chứng chạy oracle PostgreSQL/MySQL. Chỉ xuất bản sau khi tất cả reference được AC và mutant bị từ chối trên engine thật.

Nguồn gốc: nội dung và dữ liệu tổng hợp viết riêng cho CodeNavi. License: AGPL-3.0-only theo repository.
