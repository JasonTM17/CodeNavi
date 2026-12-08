# Hướng dẫn Xếp hạng doanh số liên tục

CTE totals tính doanh số từng nhân viên. DENSE_RANK theo total giảm tạo các mức 1, 2, 2, 3 khi có đồng hạng. RANK tạo khoảng trống 1, 2, 2, 4 và là mutant cần bị từ chối.

## Truy vấn tham chiếu

### postgresql

```sql
WITH totals AS (SELECT employee, CAST(SUM(amount) AS DECIMAL(20,2)) AS total FROM staff_sales GROUP BY employee) SELECT employee, total, DENSE_RANK() OVER (ORDER BY total DESC) AS sales_rank FROM totals
```

### mysql

```sql
WITH totals AS (SELECT employee, CAST(SUM(amount) AS DECIMAL(20,2)) AS total FROM staff_sales GROUP BY employee) SELECT employee, total, DENSE_RANK() OVER (ORDER BY total DESC) AS sales_rank FROM totals
```

## Kiểm chứng

Các bộ biên trong manifest kiểm tra các lỗi nêu trên. Bảng expected được tính bằng hàm Python độc lập trong generate_catalog.py. Lời giải tham chiếu và mutant cần chạy trên cả PostgreSQL và MySQL thật trước khi xuất bản; văn bản hướng dẫn này không phải bằng chứng engine đã chạy.
