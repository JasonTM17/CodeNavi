# Hướng dẫn Tăng trưởng doanh thu theo năm (YoY)

Kiểm tra year_num - LAG(year_num) = 1 để không ghép nhầm qua năm bị thiếu và chặn chia cho 0 bằng prev_rev = 0.

## Truy vấn tham chiếu

### postgresql

```sql
WITH w AS (SELECT year_num, revenue, CASE WHEN year_num - LAG(year_num) OVER (ORDER BY year_num) = 1 THEN LAG(revenue) OVER (ORDER BY year_num) ELSE NULL END AS prev_rev FROM annual_revenue) SELECT year_num, revenue, CASE WHEN prev_rev IS NULL OR prev_rev = 0 THEN NULL ELSE CAST((revenue - prev_rev) * 100.0 / prev_rev AS DECIMAL(10,2)) END AS yoy_pct FROM w
```

### mysql

```sql
WITH w AS (SELECT year_num, revenue, CASE WHEN year_num - LAG(year_num) OVER (ORDER BY year_num) = 1 THEN LAG(revenue) OVER (ORDER BY year_num) ELSE NULL END AS prev_rev FROM annual_revenue) SELECT year_num, revenue, CASE WHEN prev_rev IS NULL OR prev_rev = 0 THEN NULL ELSE CAST((revenue - prev_rev) * 100.0 / prev_rev AS DECIMAL(10,2)) END AS yoy_pct FROM w
```

## Kiểm chứng

Các bộ biên trong manifest kiểm tra các lỗi nêu trên. Bảng expected được tính bằng hàm Python độc lập trong generate_catalog.py. Lời giải tham chiếu và mutant cần chạy trên cả PostgreSQL và MySQL thật trước khi xuất bản; văn bản hướng dẫn này không phải bằng chứng engine đã chạy.
