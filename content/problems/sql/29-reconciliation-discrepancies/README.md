# Đối soát sổ cái nội bộ và ngân hàng

Tìm mọi tx_id bị lệch giữa internal_ledger và bank_settlement (mỗi bảng duy nhất theo tx_id): MISSING_BANK (thiếu ở ngân hàng), MISSING_INTERNAL (thiếu ở nội bộ), hoặc AMOUNT_MISMATCH (khác amount, kể cả một bên NULL).

## Kiểm định

Bốn bộ dữ liệu tự viết gồm một mẫu công khai và ba bộ biên. Tệp manifest chứa cả PostgreSQL và MySQL, lời giải tham chiếu và lời giải sai để phân biệt. Các bộ gắn `hidden` chỉ mô phỏng chính sách phản hồi; toàn bộ dữ liệu demo này đã công khai trong Git.

Trạng thái: **draft — native engine validation required**. Kết quả mong đợi được tính độc lập bằng Python; chưa phải bằng chứng chạy oracle PostgreSQL/MySQL. Chỉ xuất bản sau khi tất cả reference được AC và mutant bị từ chối trên engine thật.

Nguồn gốc: nội dung và dữ liệu tổng hợp viết riêng cho CodeNavi. License: AGPL-3.0-only theo repository.
