# Hướng dẫn Doanh thu theo năm và tháng

Nhóm theo cả năm và tháng lấy từ ngày lịch cố định trong fixture; lọc paid trước khi tổng hợp. Nếu chỉ nhóm tháng, tháng một của hai năm sẽ bị nhập chung. NULL amount được thay bằng 0, không dùng ngày hệ thống.

## Truy vấn tham chiếu

### postgresql

```sql
SELECT CAST(EXTRACT(YEAR FROM ordered_on) AS DECIMAL(10,0)) AS year_number, CAST(EXTRACT(MONTH FROM ordered_on) AS DECIMAL(10,0)) AS month_number, CAST(SUM(COALESCE(amount,0)) AS DECIMAL(20,2)) AS revenue FROM orders WHERE status='paid' GROUP BY CAST(EXTRACT(YEAR FROM ordered_on) AS DECIMAL(10,0)), CAST(EXTRACT(MONTH FROM ordered_on) AS DECIMAL(10,0))
```

### mysql

```sql
SELECT CAST(EXTRACT(YEAR FROM ordered_on) AS DECIMAL(10,0)) AS year_number, CAST(EXTRACT(MONTH FROM ordered_on) AS DECIMAL(10,0)) AS month_number, CAST(SUM(COALESCE(amount,0)) AS DECIMAL(20,2)) AS revenue FROM orders WHERE status='paid' GROUP BY CAST(EXTRACT(YEAR FROM ordered_on) AS DECIMAL(10,0)), CAST(EXTRACT(MONTH FROM ordered_on) AS DECIMAL(10,0))
```

## Kiểm chứng

Các bộ biên trong manifest kiểm tra các lỗi nêu trên. Bảng expected được tính bằng hàm Python độc lập trong generate_catalog.py. Lời giải tham chiếu và mutant cần chạy trên cả PostgreSQL và MySQL thật trước khi xuất bản; văn bản hướng dẫn này không phải bằng chứng engine đã chạy.
