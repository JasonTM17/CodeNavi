# Hướng dẫn Đếm đơn và số tiền đã biết

COUNT(*) đếm mọi dòng còn COUNT(amount) bỏ qua NULL. Giá trị 0 vẫn là một giá trị và được COUNT(amount) tính. Mutant dùng COUNT(*) cho cả hai cột không phân biệt được dữ liệu thiếu.

## Truy vấn tham chiếu

### postgresql

```sql
SELECT store_id, COUNT(*) AS order_count, COUNT(amount) AS known_amount_count FROM orders GROUP BY store_id
```

### mysql

```sql
SELECT store_id, COUNT(*) AS order_count, COUNT(amount) AS known_amount_count FROM orders GROUP BY store_id
```

## Kiểm chứng

Các bộ biên trong manifest kiểm tra các lỗi nêu trên. Bảng expected được tính bằng hàm Python độc lập trong generate_catalog.py. Lời giải tham chiếu và mutant cần chạy trên cả PostgreSQL và MySQL thật trước khi xuất bản; văn bản hướng dẫn này không phải bằng chứng engine đã chạy.
