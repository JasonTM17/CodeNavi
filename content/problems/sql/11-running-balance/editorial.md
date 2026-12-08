# Hướng dẫn Tổng giao dịch cộng dồn

SUM cửa sổ phân vùng theo tài khoản, thứ tự ngày rồi id. Khung ROWS từ đầu đến dòng hiện tại cộng riêng từng giao dịch. Mutant bỏ id và dùng khung mặc định theo ngày có thể cộng cả các dòng đồng ngày cùng lúc.

## Truy vấn tham chiếu

### postgresql

```sql
SELECT account_id, id, CAST(SUM(amount) OVER (PARTITION BY account_id ORDER BY occurred_on, id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS DECIMAL(20,2)) AS running_total FROM transactions
```

### mysql

```sql
SELECT account_id, id, CAST(SUM(amount) OVER (PARTITION BY account_id ORDER BY occurred_on, id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS DECIMAL(20,2)) AS running_total FROM transactions
```

## Kiểm chứng

Các bộ biên trong manifest kiểm tra các lỗi nêu trên. Bảng expected được tính bằng hàm Python độc lập trong generate_catalog.py. Lời giải tham chiếu và mutant cần chạy trên cả PostgreSQL và MySQL thật trước khi xuất bản; văn bản hướng dẫn này không phải bằng chứng engine đã chạy.
