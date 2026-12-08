# Hướng dẫn So với tháng liền trước

LAG tìm bản ghi đứng trước, sau đó kiểm tra chênh lệch month_number có đúng 1 hay không. Chỉ khi liên tiếp mới lấy amount trước, còn thiếu tháng trả NULL. LAG đơn thuần không đủ để biểu diễn tháng lịch liền trước.

## Truy vấn tham chiếu

### postgresql

```sql
SELECT month_number, amount, CASE WHEN month_number - LAG(month_number) OVER (ORDER BY month_number) = 1 THEN LAG(amount) OVER (ORDER BY month_number) ELSE NULL END AS previous_amount FROM monthly_sales
```

### mysql

```sql
SELECT month_number, amount, CASE WHEN month_number - LAG(month_number) OVER (ORDER BY month_number) = 1 THEN LAG(amount) OVER (ORDER BY month_number) ELSE NULL END AS previous_amount FROM monthly_sales
```

## Kiểm chứng

Các bộ biên trong manifest kiểm tra các lỗi nêu trên. Bảng expected được tính bằng hàm Python độc lập trong generate_catalog.py. Lời giải tham chiếu và mutant cần chạy trên cả PostgreSQL và MySQL thật trước khi xuất bản; văn bản hướng dẫn này không phải bằng chứng engine đã chạy.
