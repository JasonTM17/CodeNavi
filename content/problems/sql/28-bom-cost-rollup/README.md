# Tổng chi phí định mức nguyên vật liệu (Recursive BOM)

Bắt đầu từ sản phẩm gốc part_id = 1 (hệ số 1), bung cây bom_edges (tối đa độ sâu 5) để nhân dồn số lượng qty. Tính tổng chi phí = Σ(hệ số × unit_cost) theo UNION ALL (giữ mọi đường dẫn dùng chung linh kiện). Nếu không có part_id = 1, trả rỗng.

## Kiểm định

Bốn bộ dữ liệu tự viết gồm một mẫu công khai và ba bộ biên. Tệp manifest chứa cả PostgreSQL và MySQL, lời giải tham chiếu và lời giải sai để phân biệt. Các bộ gắn `hidden` chỉ mô phỏng chính sách phản hồi; toàn bộ dữ liệu demo này đã công khai trong Git.

Trạng thái: **draft — native engine validation required**. Kết quả mong đợi được tính độc lập bằng Python; chưa phải bằng chứng chạy oracle PostgreSQL/MySQL. Chỉ xuất bản sau khi tất cả reference được AC và mutant bị từ chối trên engine thật.

Nguồn gốc: nội dung và dữ liệu tổng hợp viết riêng cho CodeNavi. License: AGPL-3.0-only theo repository.
