# Hướng dẫn Hai nhóm doanh số cao nhất

Tổng hợp doanh số rồi xếp DENSE_RANK. Chọn sales_rank <= 2 giữ tất cả nhân viên ở hai mức cao nhất, kể cả nhiều người ở mức thứ hai. ROW_NUMBER chỉ giữ hai cá nhân và làm mất các đáp án đồng hạng.

## Truy vấn tham chiếu

### postgresql

```sql
WITH totals AS (SELECT employee, CAST(SUM(amount) AS DECIMAL(20,2)) AS total FROM staff_sales GROUP BY employee), ranked AS (SELECT employee, total, DENSE_RANK() OVER (ORDER BY total DESC) AS sales_rank FROM totals) SELECT employee, total, sales_rank FROM ranked WHERE sales_rank <= 2
```

### mysql

```sql
WITH totals AS (SELECT employee, CAST(SUM(amount) AS DECIMAL(20,2)) AS total FROM staff_sales GROUP BY employee), ranked AS (SELECT employee, total, DENSE_RANK() OVER (ORDER BY total DESC) AS sales_rank FROM totals) SELECT employee, total, sales_rank FROM ranked WHERE sales_rank <= 2
```

## Kiểm chứng

Các bộ biên trong manifest kiểm tra các lỗi nêu trên. Bảng expected được tính bằng hàm Python độc lập trong generate_catalog.py. Lời giải tham chiếu và mutant cần chạy trên cả PostgreSQL và MySQL thật trước khi xuất bản; văn bản hướng dẫn này không phải bằng chứng engine đã chạy.
