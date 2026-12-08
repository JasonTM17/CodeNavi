# Hướng dẫn Mã đã được dùng nhiều lần

Bỏ NULL trước GROUP BY, rồi dùng HAVING COUNT(*) >= 2. Mã rỗng vẫn là chuỗi hợp lệ; case và khoảng trắng được giữ bởi collation đã chọn. Mutant không loại NULL sẽ tạo thêm một nhóm NULL không được yêu cầu.

## Truy vấn tham chiếu

### postgresql

```sql
SELECT code, COUNT(*) AS usage_count FROM redemptions WHERE code IS NOT NULL GROUP BY code HAVING COUNT(*) >= 2
```

### mysql

```sql
SELECT code, COUNT(*) AS usage_count FROM redemptions WHERE code IS NOT NULL GROUP BY code HAVING COUNT(*) >= 2
```

## Kiểm chứng

Các bộ biên trong manifest kiểm tra các lỗi nêu trên. Bảng expected được tính bằng hàm Python độc lập trong generate_catalog.py. Lời giải tham chiếu và mutant cần chạy trên cả PostgreSQL và MySQL thật trước khi xuất bản; văn bản hướng dẫn này không phải bằng chứng engine đã chạy.
