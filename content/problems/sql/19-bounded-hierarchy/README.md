# Chuỗi cấp quản lý có giới hạn

Bắt đầu nhân viên id 1 ở depth 0, đi xuống các nhân viên có manager_id bằng id ở bước trước. Trả id, name, depth đến depth 3, giữ mỗi đường đi (UNION ALL). Chuỗi có thể có vòng; giới hạn depth phải dừng nó. Nhân viên không nối với id 1 không xuất hiện.

## Kiểm định

Bốn bộ dữ liệu tự viết gồm một mẫu công khai và ba bộ biên. Tệp manifest chứa cả PostgreSQL và MySQL, lời giải tham chiếu và lời giải sai để phân biệt. Các bộ gắn `hidden` chỉ mô phỏng chính sách phản hồi; toàn bộ dữ liệu demo này đã công khai trong Git.

Trạng thái: **draft — native engine validation required**. Kết quả mong đợi được tính độc lập bằng Python; chưa phải bằng chứng chạy oracle PostgreSQL/MySQL. Chỉ xuất bản sau khi tất cả reference được AC và mutant bị từ chối trên engine thật.

Nguồn gốc: nội dung và dữ liệu tổng hợp viết riêng cho CodeNavi. License: AGPL-3.0-only theo repository.
