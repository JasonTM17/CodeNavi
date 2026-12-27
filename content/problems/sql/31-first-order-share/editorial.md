# Hướng dẫn Tỷ lệ thanh toán ngay ở đơn hàng đầu tiên

ROW_NUMBER phân vùng theo customer_id, sắp (ordered_on ASC, id ASC). Tie-breaker id DESC sẽ lấy sai đơn khi khách tạo nhiều đơn trong cùng ngày.

## Truy vấn tham chiếu

### postgresql

```sql
WITH firsts AS (SELECT status, ROW_NUMBER() OVER (PARTITION BY customer_id ORDER BY ordered_on ASC, id ASC) AS rn FROM cust_orders) SELECT COUNT(*) AS customers, CAST(SUM(CASE WHEN status = 'paid' THEN 1 ELSE 0 END) * 100.0 / COUNT(*) AS DECIMAL(10,2)) AS paid_pct FROM firsts WHERE rn = 1 HAVING COUNT(*) > 0
```

### mysql

```sql
WITH firsts AS (SELECT status, ROW_NUMBER() OVER (PARTITION BY customer_id ORDER BY ordered_on ASC, id ASC) AS rn FROM cust_orders) SELECT COUNT(*) AS customers, CAST(SUM(CASE WHEN status = 'paid' THEN 1 ELSE 0 END) * 100.0 / COUNT(*) AS DECIMAL(10,2)) AS paid_pct FROM firsts WHERE rn = 1 HAVING COUNT(*) > 0
```

## Kiểm chứng

Các bộ biên trong manifest kiểm tra các lỗi nêu trên. Bảng expected được tính bằng hàm Python độc lập trong generate_catalog.py. Lời giải tham chiếu và mutant cần chạy trên cả PostgreSQL và MySQL thật trước khi xuất bản; văn bản hướng dẫn này không phải bằng chứng engine đã chạy.
