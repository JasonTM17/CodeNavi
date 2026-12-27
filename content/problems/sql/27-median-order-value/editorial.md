# Hướng dẫn Trung vị giá trị đơn hàng theo cửa hàng

Lọc bỏ NULL trước khi đánh ROW_NUMBER và COUNT(*) OVER. Chọn hai chỉ số giữa FLOOR((cnt+1)/2) và FLOOR((cnt+2)/2) rồi AVG chạy chuẩn cả odd và even trên PostgreSQL lẫn MySQL.

## Truy vấn tham chiếu

### postgresql

```sql
WITH valid AS (SELECT store_id, amount FROM store_orders WHERE amount IS NOT NULL), ranked AS (SELECT store_id, amount, ROW_NUMBER() OVER (PARTITION BY store_id ORDER BY amount) AS rn, COUNT(*) OVER (PARTITION BY store_id) AS cnt FROM valid) SELECT store_id, CAST(AVG(amount) AS DECIMAL(20,2)) AS median_amount FROM ranked WHERE rn IN (FLOOR((cnt + 1) / 2.0), FLOOR((cnt + 2) / 2.0)) GROUP BY store_id
```

### mysql

```sql
WITH valid AS (SELECT store_id, amount FROM store_orders WHERE amount IS NOT NULL), ranked AS (SELECT store_id, amount, ROW_NUMBER() OVER (PARTITION BY store_id ORDER BY amount) AS rn, COUNT(*) OVER (PARTITION BY store_id) AS cnt FROM valid) SELECT store_id, CAST(AVG(amount) AS DECIMAL(20,2)) AS median_amount FROM ranked WHERE rn IN (FLOOR((cnt + 1) / 2.0), FLOOR((cnt + 2) / 2.0)) GROUP BY store_id
```

## Kiểm chứng

Các bộ biên trong manifest kiểm tra các lỗi nêu trên. Bảng expected được tính bằng hàm Python độc lập trong generate_catalog.py. Lời giải tham chiếu và mutant cần chạy trên cả PostgreSQL và MySQL thật trước khi xuất bản; văn bản hướng dẫn này không phải bằng chứng engine đã chạy.
