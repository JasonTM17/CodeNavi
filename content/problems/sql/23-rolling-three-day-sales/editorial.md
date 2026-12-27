# Hướng dẫn Doanh thu trượt đúng 3 ngày lịch

Self-join theo khoảng ngày lịch [d-2, d] xử lý chính xác trường hợp thiếu ngày. Mutant dùng ROWS BETWEEN 2 PRECEDING lấy nhầm 3 dòng gần nhất bất kể khoảng cách lịch.

## Truy vấn tham chiếu

### postgresql

```sql
SELECT a.sale_date, CAST(SUM(b.amount) AS DECIMAL(20,2)) AS rolling_3d FROM daily_sales a JOIN daily_sales b ON b.sale_date BETWEEN a.sale_date - 2 AND a.sale_date GROUP BY a.sale_date
```

### mysql

```sql
SELECT a.sale_date, CAST(SUM(b.amount) AS DECIMAL(20,2)) AS rolling_3d FROM daily_sales a JOIN daily_sales b ON b.sale_date BETWEEN DATE_SUB(a.sale_date, INTERVAL 2 DAY) AND a.sale_date GROUP BY a.sale_date
```

## Kiểm chứng

Các bộ biên trong manifest kiểm tra các lỗi nêu trên. Bảng expected được tính bằng hàm Python độc lập trong generate_catalog.py. Lời giải tham chiếu và mutant cần chạy trên cả PostgreSQL và MySQL thật trước khi xuất bản; văn bản hướng dẫn này không phải bằng chứng engine đã chạy.
