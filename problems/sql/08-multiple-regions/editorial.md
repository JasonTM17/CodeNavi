# Hướng dẫn Sản phẩm được bán ở nhiều khu vực

Đếm COUNT(DISTINCT region) theo product_id rồi lọc bằng HAVING. DISTINCT giữ một lần cho mỗi khu vực và COUNT tự bỏ NULL. Mutant dùng COUNT(region) nhầm số giao dịch với số khu vực.

## Truy vấn tham chiếu

### postgresql

```sql
SELECT product_id, COUNT(DISTINCT region) AS region_count FROM sales GROUP BY product_id HAVING COUNT(DISTINCT region) >= 2
```

### mysql

```sql
SELECT product_id, COUNT(DISTINCT region) AS region_count FROM sales GROUP BY product_id HAVING COUNT(DISTINCT region) >= 2
```

## Kiểm chứng

Các bộ biên trong manifest kiểm tra các lỗi nêu trên. Bảng expected được tính bằng hàm Python độc lập trong generate_catalog.py. Lời giải tham chiếu và mutant cần chạy trên cả PostgreSQL và MySQL thật trước khi xuất bản; văn bản hướng dẫn này không phải bằng chứng engine đã chạy.
